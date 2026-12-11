// Checks that local n8n is up and that N8N_API_KEY from .env works.
// Prints only status codes, never the key.
// Usage: node scripts/check-n8n.mjs
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const base = process.env.N8N_BASE_URL || 'http://localhost:5678';

async function main() {
  let ok = true;

  try {
    const health = await fetch(`${base}/healthz`);
    console.log(`n8n health:     ${health.status} ${health.ok ? 'OK' : 'FAIL'}`);
    ok &&= health.ok;
  } catch {
    console.log(`n8n health:     not reachable at ${base} (is Docker running? docker compose up -d)`);
    process.exit(1);
  }

  const key = process.env.N8N_API_KEY;
  if (!key) {
    console.log('n8n API:        N8N_API_KEY missing in .env (create it in n8n: Settings -> n8n API)');
    process.exit(1);
  }

  const res = await fetch(`${base}/api/v1/workflows?limit=1`, {
    headers: { 'X-N8N-API-KEY': key, accept: 'application/json' },
  });
  console.log(`n8n API (key):  ${res.status} ${res.ok ? 'OK' : 'FAIL'}`);
  ok &&= res.ok;

  process.exit(ok ? 0 : 1);
}

main();
