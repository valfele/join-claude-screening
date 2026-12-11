// Small helper for the local n8n public API (http://localhost:5678/api/v1).
// Never prints the API key; errors show method, path and status only (plus n8n's message).
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.join(import.meta.dirname, '..', '..');
export const N8N_URL = process.env.N8N_URL || 'http://localhost:5678';

export function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file);
  if (!process.env.N8N_API_KEY) throw new Error('N8N_API_KEY missing in .env');
}

export async function n8n(method, apiPath, body) {
  const res = await fetch(`${N8N_URL}/api/v1${apiPath}`, {
    method,
    headers: { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    const msg = json.message || json.raw || '';
    throw new Error(`n8n ${method} ${apiPath.split('?')[0]} -> ${res.status} ${String(msg).slice(0, 300)}`);
  }
  return json;
}
