// Review report for Valentin: all logged results of one job as an HTML page (recommendation, note, evidence quotes,
// link to the application in JOIN). The workflow rewrites the same files after every run with new applications;
// this script does it on demand. Output: data/reports/pruefbericht-<jobId>.html (gitignored, local only).
// Terminal: counts only. Usage: npm run review -- <jobId>   (without jobId: every non-test job in JOIN_JOB_IDS)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { n8n, loadEnv, ROOT } from './lib/n8n.mjs';
import { LOG_TABLE, loadScorecards } from './build-workflow.mjs';

const { renderReport } = createRequire(import.meta.url)('../src/report.js');
loadEnv();
const scorecards = loadScorecards();
const arg = process.argv.slice(2).find((a) => /^\d+$/.test(a));
const jobs = arg
  ? [arg]
  : String(process.env.JOIN_JOB_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter((id) => id && scorecards[id] && !String(scorecards[id].jobTitle).startsWith('Test'));
if (!jobs.length) throw new Error('no job: pass a JOIN job id (npm run review -- <jobId>)');
const template = String(process.env.JOIN_APP_URL_TEMPLATE || '').trim();

const table = (await n8n('GET', `/data-tables?filter=${encodeURIComponent(JSON.stringify({ name: LOG_TABLE }))}`)).data.find((t) => t.name === LOG_TABLE);
const rows = [];
let cursor = null;
do {
  const r = await n8n('GET', `/data-tables/${table.id}/rows?limit=250${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  rows.push(...r.data);
  cursor = r.nextCursor;
} while (cursor);

const dir = path.join(ROOT, 'data', 'reports');
fs.mkdirSync(dir, { recursive: true });
for (const jobId of jobs) {
  const file = path.join(dir, `pruefbericht-${jobId}.html`);
  fs.writeFileSync(file, renderReport({ jobId, scorecard: scorecards[jobId], rows, template }));
  const list = rows.filter((r) => String(r.jobId) === String(jobId));
  console.log(`Job ${jobId}: ${list.length} rows, written to JOIN: ${list.filter((r) => r.writeBack).length}, links: ${template ? 'yes' : 'no'} -> ${path.relative(ROOT, file)}`);
}
