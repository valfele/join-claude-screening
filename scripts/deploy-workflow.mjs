// Builds the workflow and creates/updates it in the local n8n (by name), filling in credential ids by name.
// Nodes whose credential does not exist yet (e.g. "Anthropic API" before the key is there) are deployed
// without it; that node is only used with CLAUDE_MODE=live. The workflow is NOT activated here.
// Usage: npm run deploy
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkflow, WORKFLOW_NAME } from './build-workflow.mjs';
import { n8n, loadEnv, ROOT, N8N_URL } from './lib/n8n.mjs';

loadEnv();
const wf = buildWorkflow();
fs.writeFileSync(path.join(ROOT, 'workflow', 'screening.json'), JSON.stringify(wf, null, 2) + '\n');

const creds = (await n8n('GET', '/credentials?limit=250')).data;
const missing = new Set();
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

const existing = (await n8n('GET', `/workflows?name=${encodeURIComponent(WORKFLOW_NAME)}&limit=50`)).data.filter((w) => w.name === WORKFLOW_NAME && !w.isArchived);
if (existing.length > 1) throw new Error(`more than one workflow named "${WORKFLOW_NAME}" – please delete the extra ones in n8n`);
const body = { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings };
let result;
if (existing.length) result = await n8n('PUT', `/workflows/${existing[0].id}`, body);
else result = await n8n('POST', '/workflows', body);

console.log(`${existing.length ? 'Updated' : 'Created'} workflow "${WORKFLOW_NAME}" (${result.id}): ${N8N_URL}/workflow/${result.id}`);
console.log(`Active: ${result.active ? 'yes' : 'no (manual runs only)'}`);
if (missing.size) console.log(`Credentials not yet in n8n (nodes deployed without them): ${[...missing].join(', ')}`);
