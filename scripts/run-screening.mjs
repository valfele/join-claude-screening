// Starts one manual run of the workflow in the local n8n, waits for it and shows the result.
// Terminal: ids, status, recommendation, score, Claude usage only (no CV text, no names).
// Full results incl. note texts -> data/screening-report-<time>.md (gitignored, local only).
// Usage: npm run screening
//        npm run screening -- --reassess-job <jobId>  (assess all logged applications of that job again: new note "Neubewertung")
//        npm run screening -- --reassess-app <applicationId>
//        npm run screening -- --reset-test-job   (first deletes the log rows of the TEST job, so its
//                                                 applications are assessed again – only for the scorecard with tagLabel "Test")
import fs from 'node:fs';
import path from 'node:path';
import { n8n, loadEnv, ROOT } from './lib/n8n.mjs';
import { WORKFLOW_NAME, LOG_TABLE, loadScorecards } from './build-workflow.mjs';

loadEnv();
const wf = (await n8n('GET', `/workflows?name=${encodeURIComponent(WORKFLOW_NAME)}`)).data.find((w) => w.name === WORKFLOW_NAME && !w.isArchived);
if (!wf) throw new Error(`workflow "${WORKFLOW_NAME}" not found – run npm run deploy first`);
const tables0 = (await n8n('GET', `/data-tables?filter=${encodeURIComponent(JSON.stringify({ name: LOG_TABLE }))}`)).data;
const logTable = tables0.find((t) => t.name === LOG_TABLE);
if (process.argv.includes('--reset-test-job')) {
  const testJobs = Object.values(loadScorecards()).filter((sc) => String(sc.jobTitle).startsWith('Test')).map((sc) => Number(sc.jobId));
  if (testJobs.length !== 1) throw new Error('expected exactly one scorecard with tagLabel "Test"');
  const filter = { type: 'and', filters: [{ columnName: 'jobId', condition: 'eq', value: testJobs[0] }] };
  await n8n('DELETE', `/data-tables/${logTable.id}/rows/delete?filter=${encodeURIComponent(JSON.stringify(filter))}`);
  console.log(`Log rows of test job ${testJobs[0]} deleted – its applications will be assessed again.`);
}
const appIdx = process.argv.indexOf('--reassess-app');
if (appIdx > 0) {
  const applicationId = Number(process.argv[appIdx + 1]);
  if (!applicationId) throw new Error('--reassess-app needs a JOIN application id');
  const filter = { type: 'and', filters: [{ columnName: 'applicationId', condition: 'eq', value: applicationId }] };
  await n8n('PATCH', `/data-tables/${logTable.id}/rows/update`, { filter, data: { status: 'reassess' } });
  console.log(`Application ${applicationId} marked "reassess".`);
}
const reIdx = process.argv.indexOf('--reassess-job');
if (reIdx > 0) {
  const jobId = Number(process.argv[reIdx + 1]);
  if (!jobId) throw new Error('--reassess-job needs a JOIN job id');
  const filter = { type: 'and', filters: [{ columnName: 'jobId', condition: 'eq', value: jobId }] };
  await n8n('PATCH', `/data-tables/${logTable.id}/rows/update`, { filter, data: { status: 'reassess' } });
  console.log(`Job ${jobId}: all logged applications marked "reassess" – they get a new note (Neubewertung) and their tags are replaced.`);
}
const started = new Date();
const { executionId } = await n8n('POST', `/workflows/${wf.id}/run`, {
  runData: {},
  destinationNode: { nodeName: 'Fehlermeldung an Teams', mode: 'inclusive' },
});
console.log(`Run started (execution ${executionId}) …`);

let exec;
for (let i = 0; i < 300; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  exec = await n8n('GET', `/executions/${executionId}?includeData=true`);
  if (exec.finished || !['running', 'new', 'waiting'].includes(exec.status)) break;
}
console.log(`Execution ${executionId}: ${exec.status}`);
const rd = exec.data?.resultData;
if (rd?.error) {
  // node name + message only; n8n error messages of our nodes contain no personal data
  console.log(`Stopped in node "${rd.lastNodeExecuted}": ${String(rd.error.message).slice(0, 300)}`);
}
const ran = Object.keys(rd?.runData || {});
const count = (node) => (rd?.runData?.[node] || []).reduce((s, r) => s + (r.data?.main?.flat().filter(Boolean).flatMap((x) => x).length || 0), 0);
console.log(`Listed: ${count('JOIN: Bewerbungen auflisten') ? (rd.runData['JOIN: Bewerbungen auflisten'][0].data.main[0] || []).reduce((s, p) => s + (p.json.data || []).length, 0) : 0} applications, new: ${(rd?.runData?.['Neue Bewerbungen filtern']?.[0]?.data?.main?.[0] || []).length}`);
const summary = rd?.runData?.['Lauf-Zusammenfassung']?.[0]?.data?.main?.[0]?.[0]?.json;
if (summary) console.log(`Summary: ${JSON.stringify(summary)}`);
else if (!ran.includes('Einzeln verarbeiten')) console.log('Nothing new to process.');

// processing log rows of this run
const tables = (await n8n('GET', `/data-tables?filter=${encodeURIComponent(JSON.stringify({ name: LOG_TABLE }))}`)).data;
const table = tables.find((t) => t.name === LOG_TABLE);
let rows = [];
let cursor = null;
do {
  const r = await n8n('GET', `/data-tables/${table.id}/rows?limit=250${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  rows.push(...r.data);
  cursor = r.nextCursor;
} while (cursor);
const thisRun = rows.filter((r) => new Date(r.processedAt) >= started).sort((a, b) => a.applicationId - b.applicationId);
if (thisRun.length) {
  console.log('\napplicationId  status         empfehlung     score  grund                 notiz  modus  tokens(in/out)');
  for (const r of thisRun) {
    console.log(
      `${String(r.applicationId).padEnd(14)} ${String(r.status).padEnd(14)} ${String(r.recommendation || '').padEnd(14)} ${String(r.score ?? '').padEnd(6)} ${String(r.reason || r.step || '').padEnd(21)} ${String(r.noteLength).padEnd(6)} ${String(r.mode).padEnd(6)} ${r.tokensIn}/${r.tokensOut}`,
    );
  }
  const live = thisRun.filter((r) => r.mode === 'live' && !r.storedWrite); // stored results: assessed in an earlier run
  const tin = live.reduce((s, r) => s + r.tokensIn, 0);
  const tout = live.reduce((s, r) => s + r.tokensOut, 0);
  const storedN = thisRun.filter((r) => r.storedWrite).length;
  console.log(`\nClaude calls: ${live.filter((r) => r.tokensIn > 0).length}, tokens in/out: ${tin}/${tout}${live.length ? '' : ' (no Claude calls)'}${storedN ? ` · ${storedN} stored result(s) written without a new Claude call` : ''}`);

  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const file = path.join(ROOT, 'data', `screening-report-${started.toISOString().replace(/[:.]/g, '-')}.md`);
  const md = [`# Screening-Lauf ${started.toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })} (Execution ${executionId})`, ''];
  for (const r of thisRun) {
    md.push(`## Bewerbung ${r.applicationId} (Stelle ${r.jobId}) – ${r.status}`, '');
    md.push(`- Empfehlung: ${r.recommendation || '–'} · Score: ${r.score ?? '–'} · Grund: ${r.reason || r.step || '–'}`);
    md.push(`- Modus: ${r.mode} · Modell: ${r.model} · Prompt: ${r.promptVersion} · in JOIN geschrieben: ${r.writeBack ? 'ja' : 'nein'}`);
    md.push(`- Tags: ${r.tagsJson || '[]'}`);
    if (r.errorMessage) md.push(`- Fehler: ${r.errorMessage}`);
    md.push('', '```text', r.noteText || '(keine Notiz)', '```', '');
  }
  fs.writeFileSync(file, md.join('\n'));
  fs.writeFileSync(file.replace(/\.md$/, '.json'), JSON.stringify(thisRun, null, 2));
  console.log(`Report with note texts: ${path.relative(ROOT, file)}`);
}
