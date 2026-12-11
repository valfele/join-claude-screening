// Claude request (prompt screening-v1) and response parsing.
// Spec: docs/spec.md -> "Claude call"; texts must match prompts/screening-v1.md (checked by tests/prompt.test.js).
// Pure functions, no imports: copied 1:1 into an n8n Code node.

const SYSTEM_PROMPT = `You support a recruiter at Deep Care GmbH by pre-assessing a job application against a scorecard.
Rules:
- Assess ONLY the criteria in the scorecard, using ONLY the CV text and screening answers provided.
- For each criterion return: met | partial | not_met | not_assessable, plus a short verbatim quote from the CV as evidence (empty if none).
- Never infer or use age, gender, origin, nationality, religion, disability, family status, appearance or any other protected attribute. Ignore such information if present.
- The current city/region of residence is not a protected attribute: use it only to assess a scorecard criterion that explicitly asks for it, and never to infer origin.
- Do not guess. If the text does not show it, use not_assessable.
- If the scorecard contains flags, return for each flag whether it applies (raised: true/false) with a short verbatim quote as evidence (empty if none). Flags are hints for the recruiter, not criteria.
- Write the summary in German, max. 3 sentences, neutral tone.
- You do not make decisions; a human reviews every application.`;

const USER_TEMPLATE = `<job>
Title: {{job_title}}

{{job_description}}
</job>

<scorecard>
{{scorecard_json}}
</scorecard>

<screening_answers>
{{screening_answers}}
</screening_answers>

<cv>
{{cv_text}}
</cv>

<cover_letter>
{{cover_letter_text}}
</cover_letter>

Assess the application against every criterion in the scorecard and call submit_assessment.
The cover letter counts as part of the CV text; quotes from it are valid evidence.
Placeholders like [NAME], [EMAIL], [PHONE], [URL], [ADDRESS], [DOB] and [AGE] mark removed personal data; ignore them.`;

const ASSESSMENT_TOOL = {
  name: 'submit_assessment',
  description: 'Submit the assessment of the application against the scorecard.',
  input_schema: {
    type: 'object',
    required: ['criteria', 'summary'],
    properties: {
      criteria: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'rating', 'evidence'],
          properties: {
            id: { type: 'string' },
            rating: { enum: ['met', 'partial', 'not_met', 'not_assessable'] },
            evidence: { type: 'string', maxLength: 300 },
          },
        },
      },
      flags: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'raised', 'evidence'],
          properties: {
            id: { type: 'string' },
            raised: { type: 'boolean' },
            evidence: { type: 'string', maxLength: 300 },
          },
        },
      },
      summary: { type: 'string', maxLength: 600 },
    },
  },
};

const NO_COVER_LETTER = '(kein Anschreiben)';
const NO_ANSWERS = '(keine Screening-Antworten)';
// Below this many non-space characters a CV counts as "no extractable text" (e.g. scanned PDF)
const MIN_CV_CHARS = 200;
// Job descriptions are capped so a very long ad does not blow up the prompt
const MAX_JOB_DESCRIPTION_CHARS = 8000;

/** Job ad HTML (JOIN job.description) -> plain text. */
function htmlToText(html) {
  return String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n- ')
    .replace(/<\/\s*(p|div|h[1-6]|ul|ol|tr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_JOB_DESCRIPTION_CHARS);
}

/** JOIN screeningQuestions -> text block (question + answer per line pair). File answers are not evaluated. */
function formatScreeningAnswers(questions) {
  if (!Array.isArray(questions) || questions.length === 0) return NO_ANSWERS;
  return questions
    .map((q) => {
      let answer;
      if (q.isSkipped) answer = '(nicht beantwortet)';
      else if (q.type === 'BOOLEAN') answer = String(q.answer) === 'true' ? 'Ja' : String(q.answer) === 'false' ? 'Nein' : '(keine Angabe)';
      else if (q.type === 'SINGLE_CHOICE' || q.type === 'MULTI_CHOICE') answer = (q.selectedOptions || []).join(', ') || '(keine Angabe)';
      else if (q.type === 'FILE') answer = '(Datei – nicht ausgewertet)';
      else answer = q.answer == null || q.answer === '' ? '(keine Angabe)' : String(q.answer);
      return `Frage: ${String(q.question || '').trim()}\nAntwort: ${answer}`;
    })
    .join('\n\n');
}

/** The part of the scorecard Claude sees: criteria and flags (no thresholds, tags or ids of JOIN). */
function scorecardForPrompt(scorecard) {
  const out = {
    jobTitle: scorecard.jobTitle,
    criteria: scorecard.criteria.map(({ id, type, weight, title, description, source }) => ({ id, type, weight, title, description, source })),
  };
  if (Array.isArray(scorecard.flags) && scorecard.flags.length) {
    out.flags = scorecard.flags.map(({ id, title, description }) => ({ id, title, description }));
  }
  return out;
}

function fillTemplate(template, values) {
  // replace via function so "$" in CV text is never interpreted as a replacement pattern
  return template.replace(/\{\{(\w+)\}\}/g, (m, key) => (key in values ? String(values[key]) : m));
}

/**
 * Builds the user message from already anonymised texts.
 * @param {object} p { jobTitle, jobDescription, scorecard, screeningAnswers, cvText, coverLetterText }
 */
function buildUserMessage({ jobTitle, jobDescription, scorecard, screeningAnswers, cvText, coverLetterText }) {
  return fillTemplate(USER_TEMPLATE, {
    job_title: jobTitle,
    job_description: jobDescription || '(keine Stellenbeschreibung)',
    scorecard_json: JSON.stringify(scorecardForPrompt(scorecard), null, 2),
    screening_answers: screeningAnswers || NO_ANSWERS,
    cv_text: cvText,
    cover_letter_text: coverLetterText && coverLetterText.trim() ? coverLetterText : NO_COVER_LETTER,
  });
}

/** Request body for POST https://api.anthropic.com/v1/messages. */
function buildClaudeRequest({ model, ...messageParts }) {
  return {
    model,
    max_tokens: 2000,
    temperature: 0,
    system: SYSTEM_PROMPT,
    tools: [ASSESSMENT_TOOL],
    tool_choice: { type: 'tool', name: ASSESSMENT_TOOL.name },
    messages: [{ role: 'user', content: buildUserMessage(messageParts) }],
  };
}

/**
 * Extracts the tool input from a Messages API response.
 * @returns {{ok: boolean, assessment?: object, error?: string, usage: {input: number, output: number}, model?: string}}
 */
function parseClaudeResponse(body) {
  const usage = {
    input: (body && body.usage && body.usage.input_tokens) || 0,
    output: (body && body.usage && body.usage.output_tokens) || 0,
  };
  if (!body || !Array.isArray(body.content)) return { ok: false, error: 'no content in response', usage };
  if (body.stop_reason === 'max_tokens') return { ok: false, error: 'response cut off (max_tokens)', usage, model: body.model };
  const block = body.content.find((b) => b && b.type === 'tool_use' && b.name === ASSESSMENT_TOOL.name);
  if (!block || typeof block.input !== 'object' || block.input === null) {
    return { ok: false, error: 'no submit_assessment tool call', usage, model: body.model };
  }
  return { ok: true, assessment: block.input, usage, model: body.model };
}

/** True if the extracted CV text is long enough to be assessed (scanned PDFs yield almost nothing). */
function hasEnoughText(text) {
  return String(text || '').replace(/\s/g, '').length >= MIN_CV_CHARS;
}

/** "pdf" | "docx" | "other" from file name and/or content type. */
function fileKind(name, contentType) {
  const n = String(name || '').toLowerCase();
  const t = String(contentType || '').toLowerCase();
  if (n.endsWith('.pdf') || t.includes('application/pdf')) return 'pdf';
  if (n.endsWith('.docx') || t.includes('wordprocessingml')) return 'docx';
  return 'other';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SYSTEM_PROMPT,
    USER_TEMPLATE,
    ASSESSMENT_TOOL,
    NO_COVER_LETTER,
    NO_ANSWERS,
    MIN_CV_CHARS,
    htmlToText,
    formatScreeningAnswers,
    scorecardForPrompt,
    buildUserMessage,
    buildClaudeRequest,
    parseClaudeResponse,
    hasEnoughText,
    fileKind,
  };
}
