// Claude request (prompt screening-v4) and response parsing.
// Spec: docs/spec.md -> "Claude call"; texts must match prompts/screening-v4.md (checked by tests/prompt.test.js).
// Structured JSON output via output_config.format (current Sonnet rejects forced tool_choice and temperature).
// Pure functions, no imports: copied 1:1 into an n8n Code node.

const PROMPT_VERSION_DEFAULT = 'screening-v4';

const SYSTEM_PROMPT = `You support a recruiter at Deep Care GmbH by pre-assessing a job application against a scorecard.
Rules:
- Assess ONLY the criteria in the scorecard, using ONLY the CV text and screening answers provided.
- For each criterion return: met | partial | not_met | not_assessable, plus a short verbatim quote from the CV as evidence (empty if none).
- Never infer or use age, gender, origin, nationality, religion, disability, family status, appearance or any other protected attribute. Ignore such information if present.
- The current city/region of residence is not a protected attribute: use it only to assess a scorecard criterion that explicitly asks for it, and never to infer origin.
- Do not guess. If the text does not show it, use not_assessable.
- Rate a criterion met only if the text explicitly shows it; do not infer it from a job title or an employer's name alone.
- Language levels: a certificate or level that is in preparation, planned or not yet completed does not count as reached. Rate by the level actually reached and do not present the target level as reached in the summary.
- Internships, working-student jobs and student assistant positions are not permanent employment. Do not count them as years of professional experience or as permanent positions, and call them what they are in the summary.
- If the scorecard contains flags, return for each flag whether it applies (raised: true/false) with a short verbatim quote as evidence (empty if none). Flags are hints for the recruiter, not criteria.
- Keep each evidence quote under 300 characters.
- Write the summary in German, 3 to 4 sentences (max. 800 characters), neutral tone: the strongest matches for this job first, then the main gaps or open points.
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

Assess the application against every criterion in the scorecard and answer with the assessment JSON.
The cover letter counts as part of the CV text; quotes from it are valid evidence.
Placeholders like [NAME], [EMAIL], [PHONE], [URL], [ADDRESS], [DOB] and [AGE] mark removed personal data; ignore them.`;

const RATING_ENUM = ['met', 'partial', 'not_met', 'not_assessable'];

/**
 * JSON schema of the answer for one scorecard (structured outputs: additionalProperties false everywhere,
 * no maxLength – length limits are checked in code by validateAssessment).
 * Criterion and flag ids are restricted to the scorecard's ids.
 */
function assessmentSchema(scorecard) {
  const item = (ids, valueProp) => ({
    type: 'object',
    additionalProperties: false,
    required: ['id', ...Object.keys(valueProp), 'evidence'],
    properties: { id: { type: 'string', enum: ids }, ...valueProp, evidence: { type: 'string' } },
  });
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['criteria', 'summary'],
    properties: {
      criteria: { type: 'array', items: item(scorecard.criteria.map((c) => c.id), { rating: { type: 'string', enum: RATING_ENUM } }) },
      summary: { type: 'string' },
    },
  };
  if (Array.isArray(scorecard.flags) && scorecard.flags.length) {
    schema.properties.flags = { type: 'array', items: item(scorecard.flags.map((f) => f.id), { raised: { type: 'boolean' } }) };
    schema.required = ['criteria', 'flags', 'summary'];
  }
  return schema;
}

// CLAUDE_THINKING -> request settings. "off" = no thinking (Sonnet 5.5: type "between_tools"),
// otherwise adaptive thinking at that effort; thinking tokens count against max_tokens.
const THINKING_LEVELS = ['off', 'low', 'medium', 'high'];
function thinkingSettings(level) {
  if (level === 'off' || !level) return { max_tokens: 4000, thinking: { type: 'between_tools' } };
  if (!THINKING_LEVELS.includes(level)) throw new Error(`CLAUDE_THINKING must be one of ${THINKING_LEVELS.join(', ')}`);
  return { max_tokens: 16000, thinking: { type: 'adaptive' }, effort: level };
}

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

/** Request body for POST https://api.anthropic.com/v1/messages. thinking: CLAUDE_THINKING level. */
function buildClaudeRequest({ model, thinking = 'off', ...messageParts }) {
  const t = thinkingSettings(thinking);
  const outputConfig = { format: { type: 'json_schema', schema: assessmentSchema(messageParts.scorecard) } };
  if (t.effort) outputConfig.effort = t.effort;
  return {
    model,
    max_tokens: t.max_tokens,
    thinking: t.thinking,
    output_config: outputConfig,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: buildUserMessage(messageParts) }],
  };
}

/**
 * Extracts the JSON answer from a Messages API response (thinking blocks are ignored).
 * @returns {{ok: boolean, assessment?: object, error?: string, usage: {input: number, output: number}, model?: string}}
 */
function parseClaudeResponse(body) {
  const usage = {
    input: (body && body.usage && body.usage.input_tokens) || 0,
    output: (body && body.usage && body.usage.output_tokens) || 0,
  };
  if (!body || !Array.isArray(body.content)) return { ok: false, error: 'no content in response', usage };
  const model = body.model;
  if (body.stop_reason === 'refusal') return { ok: false, error: 'request declined (refusal)', usage, model };
  if (body.stop_reason === 'max_tokens') return { ok: false, error: 'response cut off (max_tokens)', usage, model };
  const text = body.content
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('');
  if (!text.trim()) return { ok: false, error: 'no JSON answer in response', usage, model };
  try {
    const assessment = JSON.parse(text);
    if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)) throw new Error('not an object');
    return { ok: true, assessment, usage, model };
  } catch (e) {
    return { ok: false, error: 'answer is not valid JSON', usage, model };
  }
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
    PROMPT_VERSION_DEFAULT,
    SYSTEM_PROMPT,
    USER_TEMPLATE,
    THINKING_LEVELS,
    NO_COVER_LETTER,
    NO_ANSWERS,
    MIN_CV_CHARS,
    assessmentSchema,
    thinkingSettings,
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
