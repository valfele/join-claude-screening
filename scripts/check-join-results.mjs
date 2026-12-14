// Read-only check of what the workflow wrote to JOIN for the TEST job: per application
// stage/status, KI tags and number of KI notes. Prints ids, tags and counts only (no CV text, no names).
// Usage: node scripts/check-join-results.mjs [--job <jobId>] [--show-note <applicationId>]
// --job: a live job; then only the KI tags are printed (manual tags of real candidates are not shown) and --show-note is refused.
import { loadScorecards } from './build-workflow.mjs';
import { ROOT } from './lib/n8n.mjs';
import path from 'node:path';
import fs from 'node:fs';

if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
const H = { Authorization: `Bearer ${process.env.JOIN_API_TOKEN}`, 'Join-Version': '2026-11-17' };
const get = async (p) => {
  const r = await fetch(`https://api.join.com/v3${p}`, { headers: H });
  if (!r.ok) throw new Error(`GET ${p.split('?')[0]} -> ${r.status}`);
  return r.json();
};
const jobIdx = process.argv.indexOf('--job');
const liveJob = jobIdx > 0 ? String(process.argv[jobIdx + 1]) : null;
const testJobs = liveJob ? [{ jobId: liveJob }] : Object.values(loadScorecards()).filter((sc) => String(sc.jobTitle).startsWith('Test'));
const showIdx = process.argv.indexOf('--show-note');
const show = showIdx > 0 && !liveJob ? String(process.argv[showIdx + 1]) : null;

for (const { jobId } of testJobs) {
const apps = (await get(`/applications?jobId=${jobId}&limit=50`)).data;
console.log(`\n${liveJob ? 'Job' : 'Test job'} ${jobId}: ${apps.length} applications`);
console.log('applicationId  candidateId  externalId   status  stage               KI-Notizen  Tags');
for (const a of apps) {
  const notes = (await get(`/candidates/${a.candidate.id}/notes?limit=50`)).data || [];
  const ki = notes.filter((n) => String(n.content).startsWith('KI-Vorabeinschätzung'));
  console.log(
    `${String(a.id).padEnd(14)} ${String(a.candidate.id).padEnd(12)} ${String(a.externalId || '-').padEnd(12)} ${a.status.padEnd(7)} ${a.currentStage.type.padEnd(19)} ${String(ki.length).padEnd(11)} ${JSON.stringify(liveJob ? (a.candidate.tags || []).filter((t) => /^KI/.test(t)) : a.candidate.tags)}`,
  );
  if (show && String(a.id) === show) for (const n of ki) console.log(`\n--- note ${n.id} (${n.content.length} chars) ---\n${n.content}\n`);
}
}
