// Node "Neue Bewerbungen filtern": all listed applications minus those already in the processing log.
// Only ACTIVE applications of allowed jobs; at most MAX_PER_RUN per run (cost guard).
// Status "reassess" in the log = assess again on demand (new note "Neubewertung", tags replaced).
// WRITE_BACK=true: a result that is in the log but not yet in JOIN (dry run, or a failed write) is written
// as stored – no new Claude call, so exactly the note that was reviewed goes to JOIN ("storedWrite").
// @include src/prompt.js
const MAX_PER_RUN = Number($env.MAX_PER_RUN || 25);
const MAX_ATTEMPTS = 3;
const mode = String($env.CLAUDE_MODE || 'mock').trim(); // an application that failed this often is no longer retried automatically
const writeBack = String($env.WRITE_BACK || 'false').trim() === 'true';
const dryRun = new Set(String($env.DRY_RUN_JOB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)); // jobs still in the dry run: never written
const allow = new Set(String($env.JOIN_JOB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));
const scorecards = new Map($('Konfiguration').all().map((i) => [String(i.json.jobId), i.json.scorecard]));
const jobs = new Map($('JOIN: Stelle laden').all().map((i) => [String(i.json.data.id), i.json.data]));
const log = new Map(
  $('Protokoll lesen')
    .all()
    .filter((i) => i.json && i.json.applicationId != null)
    .map((i) => [String(i.json.applicationId), i.json]),
);

const out = [];
const seen = new Set();
for (const page of $('JOIN: Bewerbungen auflisten').all()) {
  for (const a of page.json.data || []) {
    const id = String(a.id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (!allow.has(String(a.jobId)) || !scorecards.has(String(a.jobId))) continue; // job allowlist
    if (a.status !== 'ACTIVE') continue; // knockout-rejected, withdrawn, hired: nothing to pre-screen
    let prev = log.get(id);
    if (prev && prev.mode === 'mock' && mode === 'live') prev = undefined; // a test-mode result never blocks the real assessment
    const reassessment = Boolean(prev && prev.status === 'reassess'); // set by hand in the data table (or npm run screening -- --reassess-job)
    if (prev && prev.status === 'error' && Number(prev.attempts || 0) >= MAX_ATTEMPTS) continue;
    const stored = writeBack && mode === 'live' && !reassessment && !dryRun.has(String(a.jobId)) ? storedResult(prev) : null;
    if (prev && !reassessment && !stored && (prev.status === 'done' || prev.status === 'manual_review' || prev.status === 'skipped')) continue; // idempotency
    const job = jobs.get(String(a.jobId)) || {};
    out.push({
      json: {
        applicationId: a.id,
        jobId: a.jobId,
        jobTitle: job.title || scorecards.get(String(a.jobId)).jobTitle,
        jobDescription: htmlToText(job.description),
        scorecard: scorecards.get(String(a.jobId)),
        attempts: prev && !reassessment ? Number(prev.attempts || 0) : 0,
        reassessment,
        // header "Neubewertung" only if an earlier note of this assessment is actually in JOIN
        reassessmentNote: reassessment && Boolean(prev.writeBack || prev.noteId),
        storedWrite: Boolean(stored),
        stored,
        // note already in JOIN, only the tags failed last time -> do not create a second note
        existingNoteId: prev && prev.status === 'error' && prev.step === 'join_tags' && prev.noteId ? prev.noteId : null,
      },
    });
  }
}
return out.slice(0, MAX_PER_RUN);

// A live result that is in the log but not (completely) in JOIN: written as it is, without a new assessment.
function storedResult(prev) {
  if (!prev || prev.mode !== 'live' || !prev.noteText) return null;
  let status = prev.status;
  if (status === 'error' && (prev.step === 'join_note' || prev.step === 'join_tags')) {
    status = prev.recommendation === 'manual review' ? 'manual_review' : 'done';
  } else if (!((status === 'done' || status === 'manual_review') && !prev.writeBack)) {
    return null;
  }
  const keys = ['recommendation', 'score', 'reason', 'promptVersion', 'model', 'thinking', 'inputHash', 'tokensIn', 'tokensOut', 'criteriaJson', 'flagsJson', 'tagsJson', 'noteText', 'attempts'];
  return { status, ...Object.fromEntries(keys.map((k) => [k, prev[k] ?? null])) };
}
