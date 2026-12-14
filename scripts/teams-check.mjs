// Sends one test message to the Teams channel (TEAMS_WEBHOOK_URL in .env). Prints only the HTTP status.
// Usage: npm run teams:check
import { createRequire } from 'node:module';
import { loadEnv } from './lib/n8n.mjs';

// Guard: only sends when started on purpose (npm run teams:check passes --send), never from a test runner.
if (!process.argv.includes('--send')) {
  console.log('Not sent: start with npm run teams:check');
  process.exit(0);
}

const require = createRequire(import.meta.url);
const { teamsPayload } = require('../src/teams.js');
loadEnv();
const url = String(process.env.TEAMS_WEBHOOK_URL || '').trim();
if (!url) throw new Error('TEAMS_WEBHOOK_URL missing in .env');
const res = await fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(teamsPayload('KI-Screening: Testnachricht', ['Wenn du das liest, kommen Fehlermeldungen des KI-Screenings hier an.'])),
});
console.log(`Teams webhook: HTTP ${res.status} ${res.status === 202 || res.status === 200 ? '(accepted)' : ''}`);
