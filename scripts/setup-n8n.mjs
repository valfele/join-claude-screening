// One-time setup of the local n8n instance via its public API:
// - credentials "JOIN API v3", "JOIN API v2 (Tags)", "Anthropic API" from .env (values are never printed)
//   each restricted to its API domain, so a token can never be sent anywhere else
// - data table "KI-Screening Protokoll" (processing log, spec -> "Reliability")
// Existing items are left alone. Re-run after adding ANTHROPIC_API_KEY to .env.
// Usage: npm run setup:n8n            (create missing)
//        npm run setup:n8n -- --update (also overwrite the values of existing credentials from .env)
import { n8n, loadEnv } from './lib/n8n.mjs';

loadEnv();
const update = process.argv.includes('--update');

export const CREDENTIALS = [
  {
    name: 'JOIN API v3',
    env: 'JOIN_API_TOKEN',
    data: (v) => ({ name: 'Authorization', value: `Bearer ${v}` }),
    domain: 'api.join.com',
  },
  {
    name: 'JOIN API v2 (Tags)',
    env: 'JOIN_API_TOKEN',
    data: (v) => ({ name: 'Authorization', value: v }), // v2 expects the plain token, no "Bearer"
    domain: 'api.join.com',
  },
  {
    name: 'Anthropic API',
    env: 'ANTHROPIC_API_KEY',
    data: (v) => ({ name: 'x-api-key', value: v }),
    domain: 'api.anthropic.com',
  },
];

export const LOG_TABLE = 'KI-Screening Protokoll';
const LOG_COLUMNS = [
  ['applicationId', 'number'],
  ['jobId', 'number'],
  ['candidateId', 'number'],
  ['status', 'string'], // done | manual_review | skipped | error | reassess
  ['recommendation', 'string'],
  ['score', 'number'],
  ['reason', 'string'],
  ['step', 'string'],
  ['errorMessage', 'string'],
  ['promptVersion', 'string'],
  ['model', 'string'],
  ['mode', 'string'], // live | mock
  ['thinking', 'string'], // CLAUDE_THINKING of the run: off | low | medium | high
  ['inputHash', 'string'],
  ['tokensIn', 'number'],
  ['tokensOut', 'number'],
  ['criteriaJson', 'string'],
  ['flagsJson', 'string'],
  ['tagsJson', 'string'],
  ['noteText', 'string'],
  ['noteLength', 'number'],
  ['writeBack', 'boolean'],
  ['storedWrite', 'boolean'], // true = last action wrote a result from an earlier (dry) run, no new Claude call
  ['noteId', 'number'],
  ['attempts', 'number'],
  ['processedAt', 'date'],
];

async function main() {
  const existing = (await n8n('GET', '/credentials?limit=250')).data;
  for (const c of CREDENTIALS) {
    const value = (process.env[c.env] || '').trim();
    const found = existing.find((e) => e.name === c.name);
    const body = {
      name: c.name,
      type: 'httpHeaderAuth',
      data: { ...c.data(value), allowedHttpRequestDomains: 'domains', allowedDomains: c.domain },
    };
    if (!value) {
      console.log(`${c.name}: skipped (${c.env} is empty in .env)`);
    } else if (!found) {
      const r = await n8n('POST', '/credentials', body);
      console.log(`${c.name}: created (${r.id}), only for ${c.domain}`);
    } else if (update) {
      await n8n('PATCH', `/credentials/${found.id}`, body);
      console.log(`${c.name}: updated from .env (${found.id})`);
    } else {
      console.log(`${c.name}: exists (${found.id})`);
    }
  }

  const tables = (await n8n('GET', `/data-tables?filter=${encodeURIComponent(JSON.stringify({ name: LOG_TABLE }))}`)).data;
  const table = tables.find((t) => t.name === LOG_TABLE);
  if (table) {
    const have = new Set(table.columns.map((c) => c.name));
    const missing = LOG_COLUMNS.filter(([n]) => !have.has(n));
    for (const [name, type] of missing) await n8n('POST', `/data-tables/${table.id}/columns`, { name, type });
    console.log(`Data table "${LOG_TABLE}": exists (${table.id})${missing.length ? `, added ${missing.map((m) => m[0]).join(', ')}` : ''}`);
  } else {
    const r = await n8n('POST', '/data-tables', { name: LOG_TABLE, columns: LOG_COLUMNS.map(([name, type]) => ({ name, type })) });
    console.log(`Data table "${LOG_TABLE}": created (${r.id})`);
  }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/')}`) {
  await main();
}
