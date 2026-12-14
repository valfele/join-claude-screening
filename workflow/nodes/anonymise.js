// Node "Anonymisieren + Prompt": collects the texts, decides claude / manual review / error,
// anonymises CV, cover letter and screening answers and builds the Claude request.
// Only the request built here ever leaves n8n (in CLAUDE_MODE=live).
// @include src/anonymise.js
// @include src/prompt.js
const crypto = require('crypto');
const allow = new Set(String($env.JOIN_JOB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));
const mode = String($env.CLAUDE_MODE || 'mock').trim();
const ctx = $('Einzeln verarbeiten').itemMatching(0).json;
const app = $('JOIN: Bewerbung laden').itemMatching(0).json.data;

const docs = {};
$input.all().forEach((it, i) => {
  const src = $('Dokumente laden').itemMatching(i).json;
  const text = src.fileKind === 'pdf' && !src.downloadError ? it.json.text || '' : src.text || '';
  docs[src.kind] = { ...src, text };
});

const base = {
  applicationId: app.id,
  jobId: app.jobId,
  candidateId: app.candidate.id,
  existingTags: app.candidate.tags || [],
  mode,
  thinking: mode === 'live' ? String($env.CLAUDE_THINKING || 'off').trim() : '',
  attempt: 1,
};
const result = (extra) => [{ json: { ...base, ...extra } }];

if (String(app.jobId) !== String(ctx.jobId) || !allow.has(String(app.jobId))) {
  return result({ route: 'error', step: 'job_check', errorMessage: 'Bewerbung gehört nicht zu einer freigegebenen Stelle' });
}
if (ctx.storedWrite) return result({ route: 'stored' }); // write the stored result, nothing goes to Claude
const cv = docs.cv;
if (!cv || cv.missing) return result({ route: 'skip', reason: 'no_cv' }); // not assessed, nothing written (Valentin, 2026-12-11)
if (cv.downloadError) return result({ route: 'error', step: 'cv_download', errorMessage: cv.downloadError });
if (cv.unsupported) return result({ route: 'manual', reason: 'unsupported_format' });
if (!hasEnoughText(cv.text)) return result({ route: 'manual', reason: 'no_text' });

const known = {
  firstName: app.candidate.firstName,
  lastName: app.candidate.lastName,
  email: app.candidate.email,
  phone: app.candidate.phoneNumber,
};
const cvAnon = anonymise(cv.text, known);
const cl = docs.coverLetter;
const coverLetterText = cl && cl.text && hasEnoughText(cl.text) ? anonymise(cl.text, known).text : '';
const screeningAnswers = anonymise(formatScreeningAnswers(app.screeningQuestions), known).text;

const request = buildClaudeRequest({
  model: mode === 'live' ? String($env.ANTHROPIC_MODEL).trim() : 'testmodus',
  thinking: String($env.CLAUDE_THINKING || 'off').trim(),
  jobTitle: ctx.jobTitle,
  jobDescription: ctx.jobDescription,
  scorecard: ctx.scorecard,
  screeningAnswers,
  cvText: cvAnon.text,
  coverLetterText,
});
const inputHash = crypto
  .createHash('sha256')
  .update([cvAnon.text, coverLetterText, screeningAnswers, JSON.stringify(ctx.scorecard)].join('\n---\n'))
  .digest('hex');

return result({
  route: 'claude',
  request,
  inputHash,
  replaced: cvAnon.counts,
  hasCoverLetter: Boolean(coverLetterText),
  answeredQuestions: (app.screeningQuestions || []).filter((q) => !q.isSkipped).length,
});
