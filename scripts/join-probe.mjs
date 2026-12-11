// Read-only probe of the JOIN API (phase 3). Only GET requests.
// Prints job ids/titles, counts, ids, statuses and the STRUCTURE of application records
// (field names + types). Never prints candidate names, contact data, answers, notes or files.
// Usage: node scripts/join-probe.mjs
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
const TOKEN = process.env.JOIN_API_TOKEN;
if (!TOKEN) {
  console.log('JOIN_API_TOKEN missing in .env');
  process.exit(1);
}
const V3 = 'https://api.join.com/v3';
const V2 = 'https://api.join.com/v2';
const VERSION = '2026-11-17';

async function get(url, headers) {
  const res = await fetch(url, { method: 'GET', headers: { accept: 'application/json', ...headers } });
  let body = null;
  try {
    body = await res.json();
  } catch {}
  return { status: res.status, headers: res.headers, body };
}
const v3 = (path) => get(`${V3}${path}`, { Authorization: `Bearer ${TOKEN}`, 'Join-Version': VERSION });

// Structure only: { key: type }, arrays as [shape of first item] + length.
function shape(value, depth = 0) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length ? [`len ${value.length}`, shape(value[0], depth + 1)] : '[] (empty)';
  if (typeof value === 'object') {
    if (depth > 4) return 'object';
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v, depth + 1)]));
  }
  return typeof value;
}

function errorCode(r) {
  return r.body?.error?.code || r.body?.message || '';
}

// 1. Auth + jobs
const jobs = await v3('/jobs?limit=50');
console.log(`\n# GET /v3/jobs -> ${jobs.status} ${errorCode(jobs)}`);
console.log(
  'rate limit headers:',
  ['x-ratelimit-limit', 'x-ratelimit-burst-limit'].map((h) => `${h}=${jobs.headers.get(h)}`).join(' '),
);
if (jobs.status !== 200) process.exit(1);
for (const j of jobs.body.data) console.log(`job ${j.id} | ${j.status} | ${j.title}`);
console.log('job record shape (keys):', Object.keys(jobs.body.data[0] || {}).join(', '));

// 2. Applications per job: counts, statuses, document types, screening question texts (job config, not answers)
for (const j of jobs.body.data) {
  let cursor = null;
  const apps = [];
  do {
    const r = await v3(`/applications?jobId=${j.id}&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (r.status !== 200) {
      console.log(`applications for job ${j.id} -> ${r.status} ${errorCode(r)}`);
      break;
    }
    apps.push(...r.body.data);
    cursor = r.body.nextCursor;
  } while (cursor);

  const count = (f) => apps.reduce((m, a) => ((m[f(a)] = (m[f(a)] || 0) + 1), m), {});
  console.log(`\n# job ${j.id}: ${apps.length} applications`);
  console.log('  by status:', JSON.stringify(count((a) => a.status)));
  console.log('  by stage type:', JSON.stringify(count((a) => a.currentStage?.type ?? 'none')));
  console.log('  document types:', JSON.stringify(count((a) => a.documents.map((d) => d.type).sort().join('+') || 'none')));
  console.log('  CV file extensions:', JSON.stringify(count((a) => (a.documents.find((d) => d.type === 'CV')?.name.split('.').pop() || 'no CV').toLowerCase())));
  const hosts = new Set(apps.flatMap((a) => a.documents.map((d) => new URL(d.url).host)));
  console.log('  document URL hosts:', [...hosts].join(', ') || '-');
  const questions = new Map();
  for (const a of apps) for (const q of a.screeningQuestions) questions.set(q.question, q.type);
  console.log('  screening questions (text | type):');
  for (const [q, t] of questions) console.log(`    - ${q} | ${t}`);
  const withTags = apps.filter((a) => a.candidate.tags.length).length;
  console.log(`  candidates with tags: ${withTags}`);
  if (apps[0]) {
    console.log('  oldest/newest createdAt:', apps[0].createdAt, '/', apps[apps.length - 1].createdAt);
    console.log('  application record shape:', JSON.stringify(shape(apps[0])));
  }
}

// 3. createdAfter filter works?
const since = new Date(Date.now() - 7 * 864e5).toISOString();
const recent = await v3(`/applications?createdAfter=${encodeURIComponent(since)}&limit=50`);
console.log(`\n# GET /v3/applications?createdAfter=<7 days ago> -> ${recent.status}, ${recent.body?.data?.length ?? '-'} records, nextCursor ${recent.body?.nextCursor ? 'set' : 'null'}`);

// 4. v2: does the token work there, and how does v2 show tags? (structure only)
for (const auth of [TOKEN, `Bearer ${TOKEN}`]) {
  const r = await get(`${V2}/applications?pageSize=1`, { Authorization: auth });
  console.log(`\n# GET /v2/applications (auth ${auth === TOKEN ? 'plain token' : 'Bearer'}) -> ${r.status} ${errorCode(r)}`);
  if (r.status === 200) {
    const first = Array.isArray(r.body) ? r.body[0] : r.body?.data?.[0] ?? r.body?.items?.[0];
    console.log('  top-level shape:', JSON.stringify(shape(Array.isArray(r.body) ? { array: r.body.length } : Object.fromEntries(Object.keys(r.body).map((k) => [k, typeof r.body[k]])))));
    if (first) {
      console.log('  application keys:', Object.keys(first).join(', '));
      console.log('  application-level "tags" field:', 'tags' in first ? JSON.stringify(shape(first.tags)) : 'not present');
      console.log('  candidate keys:', first.candidate ? Object.keys(first.candidate).join(', ') : '-');
    }
    break;
  }
}
