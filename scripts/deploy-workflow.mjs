// Builds the workflows and creates/updates them in the local n8n (by name), filling in credential ids by name:
// 1. "JOIN KI-Screening – Fehlermeldung" (error workflow, emails when a run fails as a whole)
// 2. "JOIN KI-Screening" (the screening; its error workflow is set to 1.)
// Nodes whose credential does not exist yet (e.g. "SMTP Fehlermeldung" before Valentin created it) are deployed
// without it. Activation state is not changed here (see --activate / --deactivate).
// Usage: npm run deploy [-- --activate | --deactivate]
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkflow, buildErrorWorkflow, WORKFLOW_NAME, ERROR_WORKFLOW_NAME } from './build-workflow.mjs';
import { n8n, loadEnv, ROOT, N8N_URL } from './lib/n8n.mjs';

loadEnv();
const creds = (await n8n('GET', '/credentials?limit=250')).data;
const missing = new Set();

async function deploy(wf) {
  for (const node of wf.nodes) {
    if (!node.credentials) continue;
    for (const [type, ref] of Object.entries(node.credentials)) {
      const c = creds.find((x) => x.name === ref.name && x.type === type);
      if (c) node.credentials[type] = { id: c.id, name: c.name };
      else {
        missing.add(ref.name);
        delete node.credentials[type];
      }
    }
    if (!Object.keys(node.credentials).length) delete node.credentials;
  }
  const existing = (await n8n('GET', `/workflows?name=${encodeURIComponent(wf.name)}&limit=50`)).data.filter((w) => w.name === wf.name && !w.isArchived);
  if (existing.length > 1) throw new Error(`more than one workflow named "${wf.name}" – please delete the extra ones in n8n`);
  const body = { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings };
  const result = existing.length ? await n8n('PUT', `/workflows/${existing[0].id}`, body) : await n8n('POST', '/workflows', body);
  console.log(`${existing.length ? 'Updated' : 'Created'} workflow "${wf.name}" (${result.id}): ${N8N_URL}/workflow/${result.id}`);
  return result;
}

const errWf = buildErrorWorkflow();
fs.writeFileSync(path.join(ROOT, 'workflow', 'error-alert.json'), JSON.stringify(errWf, null, 2) + '\n');
const wf = buildWorkflow();
fs.writeFileSync(path.join(ROOT, 'workflow', 'screening.json'), JSON.stringify(wf, null, 2) + '\n');

// n8n only accepts a published (active) error workflow; it does nothing until a run fails
let errResult = await deploy(errWf);
if (!errResult.active && !missing.size) errResult = await n8n('POST', `/workflows/${errResult.id}/activate`);
if (errResult.active) wf.settings = { ...wf.settings, errorWorkflow: errResult.id };
else console.log('Error workflow not published yet (SMTP credential missing) – screening deployed without it.');
let result = await deploy(wf);

if (process.argv.includes('--activate') && !result.active) result = await n8n('POST', `/workflows/${result.id}/activate`);
if (process.argv.includes('--deactivate') && result.active) result = await n8n('POST', `/workflows/${result.id}/deactivate`);
console.log(`Active: ${result.active ? 'yes (schedule on)' : 'no (manual runs only)'}`);
if (missing.size) console.log(`Credentials not yet in n8n (nodes deployed without them): ${[...missing].join(', ')}`);
