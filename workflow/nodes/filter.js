// Node "Neue Bewerbungen filtern": all listed applications minus those already in the processing log.
// Only ACTIVE applications of allowed jobs; at most MAX_PER_RUN per run (cost guard).
// @include src/prompt.js
const MAX_PER_RUN = Number($env.MAX_PER_RUN || 25);
const MAX_ATTEMPTS = 3;
const mode = String($env.CLAUDE_MODE || 'mock').trim(); // an application that failed this often is no longer retried automatically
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
    if (prev && (prev.status === 'done' || prev.status === 'manual_review')) continue; // idempotency
    if (prev && prev.status === 'error' && Number(prev.attempts || 0) >= MAX_ATTEMPTS) continue;
    const job = jobs.get(String(a.jobId)) || {};
    out.push({
      json: {
        applicationId: a.id,
        jobId: a.jobId,
        jobTitle: job.title || scorecards.get(String(a.jobId)).jobTitle,
        jobDescription: htmlToText(job.description),
        scorecard: scorecards.get(String(a.jobId)),
        attempts: prev ? Number(prev.attempts || 0) : 0,
      },
    });
  }
}
return out.slice(0, MAX_PER_RUN);
