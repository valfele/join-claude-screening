// Creates the 10 FICTIONAL test applications (tests/fixtures) on the JOIN TEST job.
// Write access to JOIN: POST /v3/applications only. Approved by Valentin on 2026-12-11.
//
// Safety:
// - refuses any job whose title does not start with "Test" or that is not OFFLINE
// - refuses the live job ids from scorecards/ (all scorecards whose job title does not start with "Test")
// - idempotent: skips fixtures whose externalId (ki-test-NN) already exists on the job
// - only invented people; all emails on reserved example.* domains
//
// Note: the API cannot set screening answers -> these applications have none.
//
// Usage: node scripts/create-test-applications.mjs --job <testJobId> [--only 01,02]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadFixtures } = require('../tests/helpers.js');

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const TOKEN = process.env.JOIN_API_TOKEN;
const API = 'https://api.join.com/v3';
const HEADERS = { Authorization: `Bearer ${TOKEN}`, 'Join-Version': '2026-11-17', accept: 'application/json' };

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const jobId = Number(arg('job'));
const only = arg('only')?.split(',');
if (!TOKEN || !jobId) {
  console.log('Usage: node scripts/create-test-applications.mjs --job <testJobId> [--only 01,02]  (JOIN_API_TOKEN in .env)');
  process.exit(1);
}

// --- guards ---
const ROOT = path.join(import.meta.dirname, '..');
const liveIds = fs
  .readdirSync(path.join(ROOT, 'scorecards'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', f), 'utf8')))
  .filter((sc) => !String(sc.jobTitle).startsWith('Test'))
  .map((sc) => String(sc.jobId));
if (liveIds.includes(String(jobId))) {
  console.log(`REFUSED: ${jobId} is a live job.`);
  process.exit(1);
}
const jobRes = await fetch(`${API}/jobs/${jobId}`, { headers: HEADERS });
if (jobRes.status !== 200) {
  console.log(`REFUSED: job ${jobId} -> ${jobRes.status}`);
  process.exit(1);
}
const job = (await jobRes.json()).data;
if (!/^test/i.test(job.title) || job.status !== 'OFFLINE') {
  console.log(`REFUSED: job ${jobId} is "${job.title}" (${job.status}); only OFFLINE jobs whose title starts with "Test".`);
  process.exit(1);
}
console.log(`Test job ${jobId}: "${job.title}" (${job.status})`);

// --- existing test applications (idempotency) ---
const existing = new Set();
let cursor = null;
do {
  const r = await (await fetch(`${API}/applications?jobId=${jobId}&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: HEADERS })).json();
  for (const a of r.data) if (a.externalId) existing.add(a.externalId);
  cursor = r.nextCursor;
} while (cursor);

// --- create ---
const FILES = path.join(ROOT, 'tests', 'fixtures', 'files');
for (const { meta } of loadFixtures()) {
  if (only && !only.includes(meta.id)) continue;
  const externalId = `ki-test-${meta.id}`;
  if (existing.has(externalId)) {
    console.log(`${externalId}: already exists, skipped`);
    continue;
  }
  const file = fs.readdirSync(FILES).find((f) => f.startsWith(meta.file.replace(/\.txt$/, '')));
  const body = {
    jobId,
    externalId,
    candidate: {
      firstName: meta.firstName,
      lastName: meta.lastName,
      email: meta.email,
      // JOIN only accepts international format: "0221 4710123" -> "+49 221 4710123"
      phoneNumber: meta.phone.replace(/^0(?!0)/, '+49 '),
      countryCode: meta.lang === 'en' && meta.city === 'London' ? 'GB' : 'DE',
    },
    documents: [{ type: 'CV', name: file, data: fs.readFileSync(path.join(FILES, file)).toString('base64') }],
  };
  const res = await fetch(`${API}/applications`, {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 201) {
    const a = json.data;
    console.log(
      `${externalId}: created application ${a.id}, candidate ${a.candidate.id}, ${a.status}/${a.currentStage?.type}, documents: ${a.documents.map((d) => d.type).join('+') || 'none'}`,
    );
  } else {
    console.log(`${externalId}: FAILED ${res.status} ${json.error?.code || ''} ${JSON.stringify(json.error?.details || '')}`);
    if (res.status >= 500) process.exit(1); // outcome uncertain -> stop and check
  }
}
