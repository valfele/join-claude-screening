// Guards for the generated n8n workflow (workflow/screening.json is built from the same code).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
let wf;
let errWf;
test.before(async () => {
  const { buildWorkflow, buildErrorWorkflow } = await import('../scripts/build-workflow.mjs');
  wf = buildWorkflow();
  errWf = buildErrorWorkflow();
});

test('every Code node is valid JavaScript', () => {
  for (const n of [...wf.nodes, ...errWf.nodes].filter((x) => x.type === 'n8n-nodes-base.code')) {
    assert.doesNotThrow(() => new vm.Script(`(async function () {\n${n.parameters.jsCode}\n})`), `node "${n.name}"`);
    assert.doesNotMatch(n.parameters.jsCode, /@include|@scorecards/, `unresolved marker in "${n.name}"`);
  }
});

test('every connection points to an existing node', () => {
  for (const w of [wf, errWf]) {
    const names = new Set(w.nodes.map((n) => n.name));
    for (const [from, c] of Object.entries(w.connections)) {
      assert.ok(names.has(from), from);
      for (const out of c.main) for (const t of out) assert.ok(names.has(t.node), `${from} -> ${t.node}`);
    }
  }
});

test('credentials are referenced by name only, no secrets in the workflow', () => {
  const json = JSON.stringify([wf, errWf]);
  for (const n of [...wf.nodes, ...errWf.nodes].filter((x) => x.credentials)) {
    for (const ref of Object.values(n.credentials)) assert.deepEqual(Object.keys(ref), ['name'], n.name);
  }
  assert.doesNotMatch(json, /sk-ant-|Bearer [A-Za-z0-9]/, 'secret-like string in workflow');
  if (fs.existsSync(path.join(ROOT, '.env'))) {
    const env = Object.fromEntries(
      fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/).map((l) => l.split('=')).filter((p) => p.length >= 2),
    );
    for (const key of ['JOIN_API_TOKEN', 'ANTHROPIC_API_KEY', 'N8N_API_KEY', 'TEAMS_WEBHOOK_URL']) {
      const v = (env[key] || '').trim();
      if (v.length > 8) assert.ok(!json.includes(v), `${key} value found in workflow`);
    }
  }
});

test('JOIN calls: only reads, plus POST candidate note and PUT v2 tags – nothing else', () => {
  const http = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest');
  const joinCalls = http.filter((n) => n.parameters.url.includes('api.join.com'));
  const writes = joinCalls.filter((n) => (n.parameters.method || 'GET') !== 'GET');
  assert.deepEqual(
    writes.map((n) => `${n.parameters.method} ${n.parameters.url.replace(/\{\{.*?\}\}/g, '{}')}`).sort(),
    ['POST =https://api.join.com/v3/candidates/{}/notes', 'PUT =https://api.join.com/v2/applications/{}/tags'],
  );
  const all = JSON.stringify(wf);
  for (const forbidden of [/\/stage\b/, /\/reject\b/, /\/unreject\b/, /\/interviews\b/, /"DELETE"|'DELETE'/, /"PATCH"/]) {
    assert.doesNotMatch(all, forbidden);
  }
  // the JOIN token never goes to the document storage: downloads happen without credentials
  // (the only other HTTP call is the Teams alert, URL from .env, no credentials)
  for (const n of http) assert.match(n.parameters.url, /api\.join\.com|api\.anthropic\.com|^=\{\{ \$env\.TEAMS_WEBHOOK_URL \}\}$/, n.name);
});

test('write-back is guarded: WRITE_BACK, live mode and job allowlist', () => {
  const result = wf.nodes.find((n) => n.name === 'Ergebnis bauen').parameters.jsCode;
  assert.match(result, /\$env\.WRITE_BACK/);
  assert.match(result, /prep\.mode === 'live'/);
  assert.match(result, /allow\.has\(String\(prep\.jobId\)\)/);
  const sw = wf.nodes.find((n) => n.name === 'In JOIN schreiben?');
  assert.equal(sw.parameters.output, '={{ $json.writeBack ? ($json.skipNote ? 2 : 0) : 1 }}');
});

test('scorecards of all jobs are inlined', () => {
  const cfg = wf.nodes.find((n) => n.name === 'Konfiguration').parameters.jsCode;
  for (const f of fs.readdirSync(path.join(ROOT, 'scorecards'))) {
    const sc = JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', f), 'utf8'));
    assert.ok(cfg.includes(`"${sc.jobId}": {`), sc.jobId);
  }
});

test('workflow/screening.json is up to date (run npm run build)', () => {
  const file = path.join(ROOT, 'workflow', 'screening.json');
  assert.ok(fs.existsSync(file), 'workflow/screening.json missing');
  assert.equal(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), JSON.stringify(wf, null, 2) + '\n');
});

test('schedule: every 2nd full hour 08–16, Mon–Fri, Berlin time; manual start available', () => {
  const trig = wf.nodes.find((n) => n.name === 'Zeitplan');
  assert.equal(trig.parameters.rule.interval[0].expression, '0 8-16/2 * * 1-5');
  assert.equal(wf.settings.timezone, 'Europe/Berlin');
  assert.ok(wf.nodes.some((n) => n.type === 'n8n-nodes-base.manualTrigger'));
});

test('error alerts: Teams URL only from .env, failure does not break the run, no personal data', () => {
  const nodes = [...wf.nodes, ...errWf.nodes].filter((x) => x.type === 'n8n-nodes-base.httpRequest' && !/join\.com|anthropic\.com/.test(x.parameters.url));
  assert.equal(nodes.length, 2);
  for (const n of nodes) {
    assert.equal(n.parameters.url, '={{ $env.TEAMS_WEBHOOK_URL }}', n.name);
    assert.equal(n.onError, 'continueRegularOutput', n.name);
    assert.equal(n.credentials, undefined, n.name);
  }
  assert.deepEqual(wf.connections['Fehlermeldung vorbereiten'].main[0].map((t) => t.node), ['Fehlermeldung an Teams']);
  assert.ok(errWf.nodes.some((n) => n.type === 'n8n-nodes-base.errorTrigger'));
  const alert = wf.nodes.find((n) => n.name === 'Fehlermeldung vorbereiten').parameters.jsCode;
  assert.doesNotMatch(alert, /firstName|lastName|candidate\.email|cvText|noteText/);
});

test('Teams payload is an adaptive card message', () => {
  const { teamsPayload } = require('../src/teams');
  const p = teamsPayload('T', ['a', 'b']);
  assert.equal(p.type, 'message');
  assert.equal(p.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  assert.deepEqual(p.attachments[0].content.body.map((b) => b.text), ['T', 'a', 'b']);
});

test('application without CV is skipped: no note, no tag (status "skipped")', () => {
  const code = (name) => wf.nodes.find((n) => n.name === name).parameters.jsCode;
  assert.match(code('Anonymisieren + Prompt'), /cv\.missing\) return result\(\{ route: 'skip', reason: 'no_cv' \}\)/);
  assert.match(code('Ergebnis bauen'), /route === 'skip'\) return \{ json: \{ \.\.\.base, status: 'skipped'[^}]*writeBack: false/);
  assert.match(code('Neue Bewerbungen filtern'), /prev\.status === 'skipped'/);
});

// --- stored results (phase 6): written after review without a new Claude call ---
async function runNode(name, { env, nodes = {}, json = {}, input = [] }) {
  const code = wf.nodes.find((n) => n.name === name).parameters.jsCode;
  const $ = (n) => {
    const items = (nodes[n] || []).map((j) => ({ json: j }));
    return { all: () => items, first: () => items[0], item: items[0], itemMatching: () => items[0] };
  };
  const $input = { all: () => input.map((j) => ({ json: j })), first: () => ({ json: input[0] }) };
  const fn = new vm.Script(`(async function ($, $env, $json, $input, require) {\n${code}\n})`).runInThisContext();
  return fn($, env, json, $input, require);
}

function filterRun(prevRow, env) {
  const scorecard = JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', 'test-sales-manager.json'), 'utf8'));
  return runNode('Neue Bewerbungen filtern', {
    env: { JOIN_JOB_IDS: scorecard.jobId, CLAUDE_MODE: 'live', ...env },
    nodes: {
      Konfiguration: [{ jobId: scorecard.jobId, scorecard }],
      'JOIN: Stelle laden': [{ data: { id: Number(scorecard.jobId), title: 'X', description: '' } }],
      'JOIN: Bewerbungen auflisten': [{ data: [{ id: 1, jobId: Number(scorecard.jobId), status: 'ACTIVE' }] }],
      'Protokoll lesen': prevRow ? [{ applicationId: 1, ...prevRow }] : [],
    },
  });
}
const dryRow = { status: 'done', mode: 'live', writeBack: false, noteText: 'Notiz', tagsJson: '["KI Test: Ja"]', recommendation: 'Ja', score: 80, attempts: 1, tokensIn: 5000, tokensOut: 800 };

test('stored result: WRITE_BACK=false leaves a dry-run result alone (no second assessment)', async () => {
  assert.equal((await filterRun(dryRow, { WRITE_BACK: 'false' })).length, 0);
});

test('stored result: WRITE_BACK=true writes the dry-run result as stored, no new assessment', async () => {
  const out = await filterRun(dryRow, { WRITE_BACK: 'true' });
  assert.equal(out.length, 1);
  assert.equal(out[0].json.storedWrite, true);
  assert.equal(out[0].json.stored.noteText, 'Notiz');
  assert.equal(out[0].json.stored.status, 'done');
});

test('stored result: already written, test-mode or reassess rows are not written again as stored', async () => {
  assert.equal((await filterRun({ ...dryRow, writeBack: true }, { WRITE_BACK: 'true' })).length, 0);
  const mock = await filterRun({ ...dryRow, mode: 'mock' }, { WRITE_BACK: 'true' });
  assert.equal(mock.length, 1);
  assert.equal(mock[0].json.storedWrite, false); // test-mode result -> real assessment
  const re = await filterRun({ ...dryRow, status: 'reassess' }, { WRITE_BACK: 'true' });
  assert.equal(re[0].json.storedWrite, false);
  assert.equal(re[0].json.reassessment, true);
});

test('stored result: a failed note write is retried with the stored note (manual review keeps its status)', async () => {
  const out = await filterRun({ ...dryRow, status: 'error', step: 'join_note', recommendation: 'manual review' }, { WRITE_BACK: 'true' });
  assert.equal(out[0].json.storedWrite, true);
  assert.equal(out[0].json.stored.status, 'manual_review');
});

test('stored result: no Claude request, stored note and tags, current JOIN tags kept', async () => {
  const scorecard = JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', 'test-sales-manager.json'), 'utf8'));
  const env = { JOIN_JOB_IDS: scorecard.jobId, CLAUDE_MODE: 'live', WRITE_BACK: 'true' };
  const ctx = { jobId: Number(scorecard.jobId), scorecard, attempts: 1, storedWrite: true, stored: { ...dryRow, promptVersion: 'screening-v2', model: 'm', tagsJson: JSON.stringify([`KI ${scorecard.tagLabel}: Ja`]) } };
  const app = { id: 1, jobId: Number(scorecard.jobId), candidate: { id: 9, tags: ['Eigenes Tag'] }, documents: [], screeningQuestions: [] };
  const anon = await runNode('Anonymisieren + Prompt', {
    env,
    nodes: { 'Einzeln verarbeiten': [ctx], 'JOIN: Bewerbung laden': [{ data: app }], 'Dokumente laden': [{ kind: 'cv', storedWrite: true }] },
    input: [{ kind: 'cv', storedWrite: true }],
  });
  assert.equal(anon[0].json.route, 'stored');
  assert.equal(anon[0].json.request, undefined);
  const res = await runNode('Ergebnis bauen', { env, nodes: { 'Anonymisieren + Prompt': [anon[0].json], 'Einzeln verarbeiten': [ctx] } });
  const r = res.json;
  assert.equal(r.status, 'done');
  assert.equal(r.noteText, 'Notiz');
  assert.equal(r.writeBack, true);
  assert.equal(r.storedWrite, true);
  assert.ok(r.tags.includes('Eigenes Tag'));
  assert.ok(r.tags.includes(`KI ${scorecard.tagLabel}: Ja`));
});

test('stored result: the log row marks it, the run summary does not count it as a Claude call', async () => {
  assert.match(wf.nodes.find((n) => n.name === 'Protokoll-Zeile').parameters.jsCode, /storedWrite: Boolean\(r\.storedWrite\)/);
  assert.match(wf.nodes.find((n) => n.name === 'Lauf-Zusammenfassung').parameters.jsCode, /mode === 'live' && !r\.storedWrite/);
});

// --- Teams message per run with new applications ---
const runSummary = (rows) =>
  runNode('Lauf-Zusammenfassung', { env: {}, nodes: { Konfiguration: [{ jobId: '1', scorecard: { jobTitle: 'Sales Manager (m/w/d)' } }] }, input: rows });
const alertText = async (summary, env) => {
  const out = await runNode('Fehlermeldung vorbereiten', { env: { TEAMS_WEBHOOK_URL: 'https://example.invalid/x', ...env }, nodes: { 'Lauf-Zusammenfassung': [summary] } });
  return out.length ? out[0].json.payload.attachments[0].content.body.map((b) => b.text) : null;
};

test('Teams: a run without new applications sends nothing', async () => {
  assert.equal(await alertText({ processed: 0, byJob: {}, errors: [] }, {}), null);
  const [sum] = await runSummary([{ applicationId: 1, jobId: 1, status: 'done', recommendation: 'Ja', mode: 'live', tokensIn: 8000, tokensOut: 1200 }]);
  assert.equal(await alertText(sum.json, { TEAMS_WEBHOOK_URL: '' }), null); // no webhook configured
});

test('Teams: a run with new applications reports counts per job, dry run or written, cost – no personal data', async () => {
  const [sum] = await runSummary([
    { applicationId: 1, jobId: 1, status: 'done', recommendation: 'Ja', mode: 'live', tokensIn: 8000, tokensOut: 1200, noteText: 'geheim' },
    { applicationId: 2, jobId: 1, status: 'done', recommendation: 'Nein', mode: 'live', tokensIn: 8000, tokensOut: 1200 },
    { applicationId: 3, jobId: 1, status: 'error', step: 'cv_download', errorMessage: 'HTTP 404', mode: 'live' },
  ]);
  const dry = await alertText(sum.json, { WRITE_BACK: 'false' });
  assert.equal(dry[0], 'KI-Screening: 3 neue Bewerbungen geprüft – 1 Fehler');
  assert.ok(dry.includes('- Sales Manager (m/w/d): 3 geprüft – Ja 1 · Nein 1 · Fehler 1'));
  assert.ok(dry.some((l) => l.trim().startsWith('Probelauf')));
  assert.ok(dry.some((l) => /Claude: 2 Aufruf/.test(l)));
  assert.ok(dry.some((l) => l.includes('Bewerbung 3') && l.includes('cv_download')));
  assert.ok(!dry.join('\n').includes('geheim'));
  const live = await alertText(sum.json, { WRITE_BACK: 'true' });
  assert.ok(live.some((l) => l.trim().startsWith('Notiz und KI-Tag stehen in JOIN')));
  const partly = await alertText(sum.json, { WRITE_BACK: 'true', DRY_RUN_JOB_IDS: '1' });
  assert.ok(partly.some((l) => l.trim().startsWith('Probelauf')));
});

test('Teams: writing stored dry-run results is reported without counting them as new', async () => {
  const [sum] = await runSummary([{ applicationId: 1, jobId: 1, status: 'done', recommendation: 'Ja', mode: 'live', storedWrite: true, writeBack: true, tokensIn: 8000 }]);
  const t = await alertText(sum.json, { WRITE_BACK: 'true' });
  assert.equal(t[0], 'KI-Screening: 1 Ergebnis(se) nach JOIN geschrieben');
  assert.ok(!t.some((l) => /Claude:/.test(l)));
});

test('reassessment: header "Neubewertung" only if an earlier note is in JOIN', async () => {
  const dry = await filterRun({ ...dryRow, status: 'reassess', writeBack: false }, { WRITE_BACK: 'false' });
  assert.equal(dry[0].json.reassessment, true);
  assert.equal(dry[0].json.reassessmentNote, false);
  const written = await filterRun({ ...dryRow, status: 'reassess', writeBack: true, noteId: 5 }, { WRITE_BACK: 'true' });
  assert.equal(written[0].json.reassessmentNote, true);
});

test('DRY_RUN_JOB_IDS: a job in the dry run is never written, not even its stored results', async () => {
  const sc = JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', 'test-sales-manager.json'), 'utf8'));
  assert.equal((await filterRun(dryRow, { WRITE_BACK: 'true', DRY_RUN_JOB_IDS: sc.jobId })).length, 0);
  assert.match(wf.nodes.find((n) => n.name === 'Ergebnis bauen').parameters.jsCode, /!dryRun\.has\(String\(prep\.jobId\)\) &&/);
});

// --- review report after every run with new applications ---
test('review report: built after a run with new applications, saved only to /files/reports, before the Teams message', () => {
  const c = wf.connections;
  assert.deepEqual(c['Lauf-Zusammenfassung'].main[0].map((t) => t.node), ['Protokoll für Bericht lesen']);
  assert.deepEqual(c['Prüfbericht speichern'].main[0].map((t) => t.node), ['Fehlermeldung vorbereiten']);
  const save = wf.nodes.find((n) => n.name === 'Prüfbericht speichern');
  assert.equal(save.parameters.operation, 'write');
  assert.match(save.parameters.fileName, /^=\/files\/reports\/\{\{ \$json\.fileName \}\}$/);
  for (const n of ['Protokoll für Bericht lesen', 'Prüfbericht bauen', 'Prüfbericht speichern'])
    assert.equal(wf.nodes.find((x) => x.name === n).onError, 'continueRegularOutput', `${n}: a report problem must not stop the Teams message`);
  const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /N8N_RESTRICT_FILE_ACCESS_TO=\/files\/reports/);
  assert.match(compose, /\.\/data\/reports:\/files\/reports/);
});

test('review report: one HTML per job with evidence and JOIN link, nothing when no application was processed', async () => {
  const sc = JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', 'test-sales-manager.json'), 'utf8'));
  const row = { applicationId: 77, candidateId: 88, jobId: Number(sc.jobId), status: 'done', recommendation: 'Ja', score: 80, noteText: 'Notiz <b>', writeBack: true, criteriaJson: JSON.stringify([{ id: sc.criteria[0].id, rating: 'met', evidence: 'Beleg-Zitat' }]), flagsJson: '[]', tagsJson: '[]' };
  const nodes = (processed) => ({ 'Lauf-Zusammenfassung': [{ processed }], Konfiguration: [{ jobId: sc.jobId, scorecard: sc }] });
  const env = { JOIN_APP_URL_TEMPLATE: 'https://join.com/x/{candidateId}/a/{applicationId}' };
  assert.deepEqual(await runNode('Prüfbericht bauen', { env, nodes: nodes(0), input: [row] }), []);
  const code = wf.nodes.find((n) => n.name === 'Prüfbericht bauen').parameters.jsCode;
  const fn = new vm.Script(`(async function ($, $env, $input, Buffer) {\n${code}\n})`).runInThisContext();
  const $ = (n) => ({ first: () => ({ json: nodes(1)[n][0] }), all: () => nodes(1)[n].map((j) => ({ json: j })) });
  const out = await fn.call({ helpers: {} }, $, env, { all: () => [{ json: row }] }, Buffer);
  assert.equal(out.length, 1);
  assert.equal(out[0].json.fileName, `pruefbericht-${sc.jobId}.html`);
  const html = Buffer.from(out[0].binary.data.data, 'base64').toString('utf8');
  assert.match(html, /Beleg-Zitat/);
  assert.match(html, /https:\/\/join\.com\/x\/88\/a\/77/);
  assert.match(html, /Notiz &lt;b&gt;/); // escaped
});
