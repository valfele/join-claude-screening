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
