// Checks that local n8n is up and that N8N_API_KEY from .env works.
// Prints only status codes, never the key.
// Usage: node scripts/check-n8n.mjs
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const base = process.env.N8N_BASE_URL || 'http://localhost:5678';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// n8n needs a few seconds after (re)start: first the port is closed, then
// /healthz answers before the API routes exist (404). Retry for ~30 s.
async function fetchWhenReady(url, options) {
  let last;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      last = await fetch(url, options);
      if (last.status !== 404 && last.status < 500) return last;
    } catch {
      last = undefined;
    }
    await sleep(2000);
  }
  return last;
}

async function main() {
  const health = await fetchWhenReady(`${base}/healthz`);
  if (!health) {
    console.log(`n8n health:     not reachable at ${base} (is Docker running? docker compose up -d)`);
    process.exit(1);
  }
  console.log(`n8n health:     ${health.status} ${health.ok ? 'OK' : 'FAIL'}`);

  const key = process.env.N8N_API_KEY;
  if (!key) {
    console.log('n8n API:        N8N_API_KEY missing in .env (create it in n8n: Settings -> n8n API)');
    process.exit(1);
  }

  const res = await fetchWhenReady(`${base}/api/v1/workflows?limit=1`, {
    headers: { 'X-N8N-API-KEY': key, accept: 'application/json' },
  });
  console.log(`n8n API (key):  ${res ? res.status : 'no answer'} ${res?.ok ? 'OK' : 'FAIL'}`);

  process.exit(health.ok && res?.ok ? 0 : 1);
}

main();
