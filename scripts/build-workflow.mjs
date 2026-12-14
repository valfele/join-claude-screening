// Builds workflow/screening.json from
//   workflow/nodes/*.js   (Code node sources; "// @include src/x.js" pulls in the pure logic)
//   src/*.js              (anonymise, score, note, prompt, docx, mock – same code as the unit tests)
//   scorecards/*.json     (inlined into the node "Konfiguration", keyed by JOIN job id)
// Credentials are referenced by NAME only (ids are filled in by deploy-workflow.mjs).
// Usage: npm run build
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
export const WORKFLOW_NAME = 'JOIN KI-Screening';
export const LOG_TABLE = 'KI-Screening Protokoll';
const JOIN_VERSION = '2026-11-17';
const CRED_JOIN_V3 = { httpHeaderAuth: { name: 'JOIN API v3' } };
const CRED_JOIN_V2 = { httpHeaderAuth: { name: 'JOIN API v2 (Tags)' } };
const CRED_ANTHROPIC = { httpHeaderAuth: { name: 'Anthropic API' } };
export const ERROR_WORKFLOW_NAME = 'JOIN KI-Screening – Fehlermeldung';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n?/g, '\n');

function stripExports(src) {
  return src.replace(/\nif \(typeof module !== 'undefined' && module\.exports\) \{[\s\S]*?\n\}\n?$/, '\n').trimEnd();
}

export function loadScorecards() {
  const out = {};
  for (const f of fs.readdirSync(path.join(ROOT, 'scorecards')).filter((x) => x.endsWith('.json')).sort()) {
    const sc = JSON.parse(read(`scorecards/${f}`));
    out[String(sc.jobId)] = sc;
  }
  return out;
}

export function nodeCode(file) {
  let code = read(`workflow/nodes/${file}`);
  code = code.replace(/^\/\/ @include (src\/[\w-]+\.js)$/gm, (m, p) => `// ---- ${p} (generated, edit the file in the repo) ----\n${stripExports(read(p))}\n// ---- end ${p} ----`);
  code = code.replace('/* @scorecards */ {}', JSON.stringify(loadScorecards(), null, 2));
  return code;
}

let id = 0;
const nid = () => `n${String(++id).padStart(2, '0')}`;

function code(name, file, position, mode = 'runOnceForEachItem', extra = {}) {
  return { id: nid(), name, type: 'n8n-nodes-base.code', typeVersion: 2, position, parameters: { mode, jsCode: nodeCode(file) }, ...extra };
}

function joinV3(name, position, url, extra = {}) {
  const { parameters = {}, ...rest } = extra;
  return {
    id: nid(),
    name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position,
    parameters: {
      method: 'GET',
      url,
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'Join-Version', value: JOIN_VERSION }] },
      options: { timeout: 30000 },
      ...parameters,
    },
    credentials: CRED_JOIN_V3,
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 3000,
    ...rest,
  };
}

function switchNode(name, position, expression, numberOutputs = 2) {
  return {
    id: nid(),
    name,
    type: 'n8n-nodes-base.switch',
    typeVersion: 3.2,
    position,
    parameters: { mode: 'expression', numberOutputs, output: `={{ ${expression} }}` },
  };
}

const logTable = { __rl: true, mode: 'name', value: LOG_TABLE };

// Teams message via the "Workflows" webhook URL from .env (TEAMS_WEBHOOK_URL, never in the workflow JSON).
// A failing message must not break the run -> continue on error.
function teamsNode(name, position) {
  return {
    id: nid(),
    name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position,
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: '={{ $env.TEAMS_WEBHOOK_URL }}',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: '={{ JSON.stringify($json.payload) }}',
      options: { timeout: 30000 },
    },
  };
}

// Separate small workflow, set as "error workflow" of the screening: runs when a scheduled run fails as a whole.
export function buildErrorWorkflow() {
  id = 100;
  return {
    name: ERROR_WORKFLOW_NAME,
    nodes: [
      { id: nid(), name: 'Bei Fehler', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
      code('Meldung vorbereiten', 'error-alert.js', [240, 0], 'runOnceForAllItems'),
      teamsNode('An Teams senden', [480, 0]),
    ],
    connections: {
      'Bei Fehler': { main: [[{ node: 'Meldung vorbereiten', type: 'main', index: 0 }]] },
      'Meldung vorbereiten': { main: [[{ node: 'An Teams senden', type: 'main', index: 0 }]] },
    },
    settings: { executionOrder: 'v1', timezone: 'Europe/Berlin' },
  };
}

export function buildWorkflow() {
  id = 0;
  const nodes = [
    {
      id: nid(),
      name: 'Beschreibung',
      type: 'n8n-nodes-base.stickyNote',
      typeVersion: 1,
      position: [-40, -420],
      parameters: {
        width: 760,
        height: 300,
        content: [
          '## JOIN × Claude – KI-Vorabeinschätzung',
          'Holt neue Bewerbungen der freigegebenen Stellen (`JOIN_JOB_IDS`), anonymisiert Lebenslauf + Anschreiben, lässt sie von Claude gegen die Scorecard bewerten und schreibt Notiz + `KI <Stelle>:`-Tag zurück.',
          '',
          '**Nie:** Stufe ändern, absagen, E-Mails. Ein Mensch entscheidet.',
          '**Schalter (.env):** `WRITE_BACK=false` → nur Protokoll · `CLAUDE_MODE=mock` → Testmodus ohne Claude, wird nie nach JOIN geschrieben.',
          '',
          'Nicht hier bearbeiten: Quelle ist das Git-Repo (`workflow/nodes`, `src`, `scorecards`) → `npm run deploy`.',
        ].join('\n'),
      },
    },
    {
      id: nid(),
      name: 'Zeitplan',
      type: 'n8n-nodes-base.scheduleTrigger',
      typeVersion: 1.2,
      position: [0, 0],
      parameters: { rule: { interval: [{ field: 'cronExpression', expression: '0 8-16/2 * * 1-5' }] } },
    },
    { id: nid(), name: 'Manuell starten', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 200], parameters: {} },
    code('Konfiguration', 'config.js', [240, 100], 'runOnceForAllItems'),
    joinV3('JOIN: Stelle laden', [480, 100], '=https://api.join.com/v3/jobs/{{ $json.jobId }}'),
    joinV3(
      'JOIN: Bewerbungen auflisten',
      [720, 100],
      "={{ 'https://api.join.com/v3/applications?limit=50&jobId=' + $('Konfiguration').item.json.jobId + ($('Konfiguration').item.json.createdAfter ? '&createdAfter=' + encodeURIComponent($('Konfiguration').item.json.createdAfter) : '') }}",
      {
        parameters: {
          options: {
            timeout: 30000,
            pagination: {
              pagination: {
                paginationMode: 'updateAParameterInEachRequest',
                parameters: { parameters: [{ type: 'qs', name: 'cursor', value: '={{ $response.body.nextCursor }}' }] },
                paginationCompleteWhen: 'other',
                completeExpression: '={{ !$response.body.nextCursor }}',
                limitPagesFetched: true,
                maxRequests: 20,
              },
            },
          },
        },
      },
    ),
    {
      id: nid(),
      name: 'Protokoll lesen',
      type: 'n8n-nodes-base.dataTable',
      typeVersion: 1.1,
      position: [960, 100],
      parameters: { resource: 'row', operation: 'get', dataTableId: logTable, returnAll: true },
      executeOnce: true,
      alwaysOutputData: true,
    },
    code('Neue Bewerbungen filtern', 'filter.js', [1200, 100], 'runOnceForAllItems'),
    {
      id: nid(),
      name: 'Einzeln verarbeiten',
      type: 'n8n-nodes-base.splitInBatches',
      typeVersion: 3,
      position: [1440, 100],
      parameters: { batchSize: 1, options: {} },
    },
    code('Lauf-Zusammenfassung', 'summary.js', [1680, -120], 'runOnceForAllItems'),
    {
      id: nid(),
      name: 'Protokoll für Bericht lesen',
      type: 'n8n-nodes-base.dataTable',
      typeVersion: 1.1,
      position: [1920, -120],
      parameters: { resource: 'row', operation: 'get', dataTableId: logTable, returnAll: true },
      executeOnce: true,
      alwaysOutputData: true,
      onError: 'continueRegularOutput',
    },
    code('Prüfbericht bauen', 'report.js', [2160, -120], 'runOnceForAllItems', { onError: 'continueRegularOutput' }),
    {
      // local review report: data/reports on this PC (bind mount, the only folder n8n may write to)
      id: nid(),
      name: 'Prüfbericht speichern',
      type: 'n8n-nodes-base.readWriteFile',
      typeVersion: 1,
      position: [2400, -120],
      parameters: { operation: 'write', fileName: '=/files/reports/{{ $json.fileName }}', dataPropertyName: 'data', options: {} },
      onError: 'continueRegularOutput',
    },
    code('Fehlermeldung vorbereiten', 'alert.js', [2640, -120], 'runOnceForAllItems'),
    teamsNode('Fehlermeldung an Teams', [2880, -120]),
    joinV3('JOIN: Bewerbung laden', [1680, 200], '=https://api.join.com/v3/applications/{{ $json.applicationId }}', { onError: 'continueErrorOutput' }),
    code('Fehler beim Laden', 'load-error.js', [1920, 420]),
    code('Dokumente laden', 'documents.js', [1920, 200], 'runOnceForAllItems'),
    {
      id: nid(),
      name: 'PDF-Text auslesen',
      type: 'n8n-nodes-base.extractFromFile',
      typeVersion: 1,
      position: [2160, 200],
      parameters: { operation: 'pdf', binaryPropertyName: 'file', options: { joinPages: true, keepSource: 'json' } },
      onError: 'continueRegularOutput',
    },
    code('Anonymisieren + Prompt', 'anonymise.js', [2400, 200], 'runOnceForAllItems'),
    switchNode('Weiter?', [2640, 200], "$json.route === 'claude' ? 0 : 1"),
    switchNode('Echt oder Test?', [2880, 60], "$json.mode === 'live' ? 0 : 1"),
    {
      id: nid(),
      name: 'Claude API',
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [3120, -60],
      parameters: {
        method: 'POST',
        url: 'https://api.anthropic.com/v1/messages',
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        sendHeaders: true,
        headerParameters: { parameters: [{ name: 'anthropic-version', value: '2023-06-01' }] },
        sendBody: true,
        specifyBody: 'json',
        jsonBody: '={{ JSON.stringify($json.request) }}',
        options: { timeout: 120000 },
      },
      credentials: CRED_ANTHROPIC,
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 5000,
      onError: 'continueRegularOutput',
    },
    code('Claude-Testmodus', 'mock.js', [3120, 160]),
    code('Ergebnis bauen', 'result.js', [3360, 200]),
    switchNode('Nochmal versuchen?', [3600, 200], '$json.retry ? 0 : 1'),
    // 0 = note + tags, 1 = log only, 2 = tags only (note already written in an earlier run)
    switchNode('In JOIN schreiben?', [3840, 200], '$json.writeBack ? ($json.skipNote ? 2 : 0) : 1', 3),
    joinV3('JOIN: Notiz anlegen', [4080, 0], '=https://api.join.com/v3/candidates/{{ $json.candidateId }}/notes', {
      parameters: {
        method: 'POST',
        sendBody: true,
        specifyBody: 'json',
        jsonBody: '={{ JSON.stringify({ content: $json.noteText }) }}',
      },
      retryOnFail: false, // a write with an uncertain outcome is not repeated blindly
      onError: 'continueErrorOutput',
    }),
    {
      id: nid(),
      name: 'JOIN v2: Tags setzen',
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [4320, -100],
      parameters: {
        method: 'PUT',
        url: "=https://api.join.com/v2/applications/{{ $('Ergebnis bauen').item.json.applicationId }}/tags",
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        sendBody: true,
        specifyBody: 'json',
        jsonBody: "={{ JSON.stringify({ tags: $('Ergebnis bauen').item.json.tags }) }}",
        options: { timeout: 30000 },
      },
      credentials: CRED_JOIN_V2,
      retryOnFail: true, // PUT of the full list is idempotent
      maxTries: 3,
      waitBetweenTries: 3000,
      onError: 'continueErrorOutput',
    },
    code('Geschrieben', 'written.js', [4560, -200]),
    code('Tag-Fehler', 'tags-error.js', [4560, -20]),
    code('Notiz-Fehler', 'note-error.js', [4320, 120]),
    code('Protokoll-Zeile', 'log-row.js', [4800, 200]),
    {
      id: nid(),
      name: 'Protokoll schreiben',
      type: 'n8n-nodes-base.dataTable',
      typeVersion: 1.1,
      position: [5040, 200],
      parameters: {
        resource: 'row',
        operation: 'upsert',
        dataTableId: logTable,
        matchType: 'allConditions',
        filters: { conditions: [{ keyName: 'applicationId', condition: 'eq', keyValue: '={{ $json.applicationId }}' }] },
        columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
      },
    },
  ];

  const to = (node, index = 0) => ({ node, type: 'main', index });
  const connections = {
    Zeitplan: { main: [[to('Konfiguration')]] },
    'Manuell starten': { main: [[to('Konfiguration')]] },
    Konfiguration: { main: [[to('JOIN: Stelle laden')]] },
    'JOIN: Stelle laden': { main: [[to('JOIN: Bewerbungen auflisten')]] },
    'JOIN: Bewerbungen auflisten': { main: [[to('Protokoll lesen')]] },
    'Protokoll lesen': { main: [[to('Neue Bewerbungen filtern')]] },
    'Neue Bewerbungen filtern': { main: [[to('Einzeln verarbeiten')]] },
    'Einzeln verarbeiten': { main: [[to('Lauf-Zusammenfassung')], [to('JOIN: Bewerbung laden')]] },
    // after a run: review report (only if something was processed), then the Teams message
    'Lauf-Zusammenfassung': { main: [[to('Protokoll für Bericht lesen')]] },
    'Protokoll für Bericht lesen': { main: [[to('Prüfbericht bauen')]] },
    'Prüfbericht bauen': { main: [[to('Prüfbericht speichern')]] },
    'Prüfbericht speichern': { main: [[to('Fehlermeldung vorbereiten')]] },
    'Fehlermeldung vorbereiten': { main: [[to('Fehlermeldung an Teams')]] },
    'JOIN: Bewerbung laden': { main: [[to('Dokumente laden')], [to('Fehler beim Laden')]] },
    'Fehler beim Laden': { main: [[to('Protokoll-Zeile')]] },
    'Dokumente laden': { main: [[to('PDF-Text auslesen')]] },
    'PDF-Text auslesen': { main: [[to('Anonymisieren + Prompt')]] },
    'Anonymisieren + Prompt': { main: [[to('Weiter?')]] },
    'Weiter?': { main: [[to('Echt oder Test?')], [to('Ergebnis bauen')]] },
    'Echt oder Test?': { main: [[to('Claude API')], [to('Claude-Testmodus')]] },
    'Claude API': { main: [[to('Ergebnis bauen')]] },
    'Claude-Testmodus': { main: [[to('Ergebnis bauen')]] },
    'Ergebnis bauen': { main: [[to('Nochmal versuchen?')]] },
    'Nochmal versuchen?': { main: [[to('Echt oder Test?')], [to('In JOIN schreiben?')]] },
    'In JOIN schreiben?': { main: [[to('JOIN: Notiz anlegen')], [to('Protokoll-Zeile')], [to('JOIN v2: Tags setzen')]] },
    'JOIN: Notiz anlegen': { main: [[to('JOIN v2: Tags setzen')], [to('Notiz-Fehler')]] },
    'JOIN v2: Tags setzen': { main: [[to('Geschrieben')], [to('Tag-Fehler')]] },
    Geschrieben: { main: [[to('Protokoll-Zeile')]] },
    'Tag-Fehler': { main: [[to('Protokoll-Zeile')]] },
    'Notiz-Fehler': { main: [[to('Protokoll-Zeile')]] },
    'Protokoll-Zeile': { main: [[to('Protokoll schreiben')]] },
    'Protokoll schreiben': { main: [[to('Einzeln verarbeiten')]] },
  };

  return {
    name: WORKFLOW_NAME,
    nodes,
    connections,
    settings: { executionOrder: 'v1', timezone: 'Europe/Berlin', saveManualExecutions: true },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const wf = buildWorkflow();
  fs.writeFileSync(path.join(ROOT, 'workflow', 'screening.json'), JSON.stringify(wf, null, 2) + '\n');
  fs.writeFileSync(path.join(ROOT, 'workflow', 'error-alert.json'), JSON.stringify(buildErrorWorkflow(), null, 2) + '\n');
  console.log(`workflow/screening.json: ${wf.nodes.length} nodes, scorecards for jobs ${Object.keys(loadScorecards()).join(', ')}`);
}
