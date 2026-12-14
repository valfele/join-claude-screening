// Node "Ergebnis bauen": validates Claude's answer, computes score + recommendation in code,
// builds the note and the tag list. Invalid answer (incl. refusal, cut off) -> one retry, then manual review.
// HTTP error (e.g. wrong key, 5xx after retries) -> status "error", nothing is written; retried next run.
// @include src/score.js
// @include src/note.js
// @include src/prompt.js
// @include src/mock.js
const prep = $('Anonymisieren + Prompt').item.json;
const ctx = $('Einzeln verarbeiten').item.json;
const scorecard = ctx.scorecard;
const allow = new Set(String($env.JOIN_JOB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));
const dryRun = new Set(String($env.DRY_RUN_JOB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)); // jobs still in the dry run: never written
const promptVersion = String($env.PROMPT_VERSION || PROMPT_VERSION_DEFAULT).trim();
const configuredModel = prep.mode === 'live' ? String($env.ANTHROPIC_MODEL || '').trim() : MOCK_MODEL;
const date = new Date();
const attempts = Number(ctx.attempts || 0) + 1;

const base = {
  applicationId: prep.applicationId,
  jobId: prep.jobId,
  candidateId: prep.candidateId,
  mode: prep.mode,
  thinking: prep.thinking || '',
  promptVersion,
  model: configuredModel,
  inputHash: prep.inputHash || '',
  attempts,
  skipNote: Boolean(ctx.existingNoteId),
  noteId: ctx.existingNoteId || null,
};
const canWrite = (status) =>
  String($env.WRITE_BACK || 'false').trim() === 'true' &&
  prep.mode === 'live' && // results of the test mode are never written to JOIN
  allow.has(String(prep.jobId)) &&
  !dryRun.has(String(prep.jobId)) &&
  (status === 'done' || status === 'manual_review');

function manualReview(reason, extra = {}) {
  const noteText = buildManualReviewNote({ scorecard, reason, promptVersion, model: base.model, date, reassessment: Boolean(ctx.reassessmentNote) });
  const newTags = tagsFor('manual_review', scorecard);
  return {
    json: {
      ...base,
      ...extra,
      status: 'manual_review',
      recommendation: 'manual review',
      reason,
      noteText,
      newTags,
      tags: mergeTags(prep.existingTags, newTags, scorecard),
      writeBack: canWrite('manual_review'),
    },
  };
}

if (prep.route === 'error') return { json: { ...base, status: 'error', step: prep.step, errorMessage: prep.errorMessage, writeBack: false } };
if (prep.route === 'stored') {
  // result from an earlier (dry) run, written unchanged; the candidate's current JOIN tags are kept
  const st = ctx.stored;
  const newTags = JSON.parse(st.tagsJson || '[]');
  return {
    json: {
      ...base,
      promptVersion: st.promptVersion,
      model: st.model,
      thinking: st.thinking || '',
      inputHash: st.inputHash || '',
      attempts: Number(st.attempts || 1),
      status: st.status,
      recommendation: st.recommendation,
      score: st.score,
      reason: st.reason,
      tokensIn: Number(st.tokensIn || 0),
      tokensOut: Number(st.tokensOut || 0),
      criteriaJson: st.criteriaJson || '',
      flagsJson: st.flagsJson || '',
      noteText: st.noteText,
      newTags,
      tags: mergeTags(prep.existingTags, newTags, scorecard),
      storedWrite: true,
      writeBack: canWrite(st.status),
    },
  };
}
if (prep.route === 'skip') return { json: { ...base, status: 'skipped', recommendation: '', reason: prep.reason, writeBack: false } };
if (prep.route === 'manual') return manualReview(prep.reason);

// --- Claude answered (or failed) ---
const pass = $('Echt oder Test?').item.json;
const attempt = Number(pass.attempt || 1);
const prevIn = Number(pass.tokensInPrev || 0);
const prevOut = Number(pass.tokensOutPrev || 0);

if ($json.error) {
  const e = $json.error;
  const code = (e && (e.httpCode || e.status || e.statusCode)) || '';
  const msg = `Claude-API-Fehler ${code} ${String((e && e.message) || e).slice(0, 150)}`.trim();
  if (attempts >= 3) return manualReview('claude_error', { errorMessage: msg, tokensIn: prevIn, tokensOut: prevOut });
  return { json: { ...base, status: 'error', step: 'claude_api', errorMessage: msg, tokensIn: prevIn, tokensOut: prevOut, writeBack: false } };
}

const res = parseClaudeResponse($json);
const tokensIn = prevIn + res.usage.input;
const tokensOut = prevOut + res.usage.output;
const errors = res.ok ? validateAssessment(res.assessment, scorecard) : [res.error];
if (errors.length) {
  if (attempt < 2) {
    // back to "Echt oder Test?" once more with the same request
    return { json: { ...prep, attempt: attempt + 1, retry: true, tokensInPrev: tokensIn, tokensOutPrev: tokensOut } };
  }
  return manualReview('invalid_output', { errorMessage: errors.slice(0, 5).join('; ').slice(0, 300), tokensIn, tokensOut });
}

const model = res.model || configuredModel;
const score = computeScore(scorecard, res.assessment);
const flags = raisedFlags(scorecard, res.assessment);
const noteText = buildNote({ scorecard, assessment: res.assessment, result: score, promptVersion, model, date, flags, reassessment: Boolean(ctx.reassessmentNote) });
const newTags = tagsFor(score.recommendation, scorecard, flags);
return {
  json: {
    ...base,
    model,
    status: 'done',
    recommendation: score.recommendation,
    score: score.score,
    reason: score.reason,
    tokensIn,
    tokensOut,
    criteriaJson: JSON.stringify(res.assessment.criteria),
    flagsJson: JSON.stringify(res.assessment.flags || []),
    noteText,
    newTags,
    tags: mergeTags(prep.existingTags, newTags, scorecard),
    writeBack: canWrite('done'),
  },
};
