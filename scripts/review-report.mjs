// Review report for Valentin: all logged results of one job as an HTML page with a link to each application in JOIN.
// Contains note texts (anonymised evidence, no names) -> written to data/ only (gitignored, local).
// Terminal: counts only. Usage: npm run review -- <jobId>   (without jobId: every non-test job in JOIN_JOB_IDS)
// Link: JOIN_APP_URL_TEMPLATE in .env with {applicationId}, {candidateId} and/or {jobId}, e.g. the address of one
// application in the JOIN web app with its ids replaced by the placeholders.
import fs from 'node:fs';
import path from 'node:path';
import { n8n, loadEnv, ROOT } from './lib/n8n.mjs';
import { LOG_TABLE, loadScorecards } from './build-workflow.mjs';

loadEnv();
const scorecards = loadScorecards();
const arg = process.argv.slice(2).find((a) => /^\d+$/.test(a));
const jobs = arg
  ? [arg]
  : String(process.env.JOIN_JOB_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter((id) => id && scorecards[id] && !String(scorecards[id].jobTitle).startsWith('Test'));
if (!jobs.length) throw new Error('no job: pass a JOIN job id (npm run review -- <jobId>)');

const template = String(process.env.JOIN_APP_URL_TEMPLATE || '').trim();
const link = (r) =>
  template && /^https:\/\/([a-z0-9-]+\.)*join\.com\//.test(template)
    ? template.replaceAll('{applicationId}', r.applicationId).replaceAll('{candidateId}', r.candidateId).replaceAll('{jobId}', r.jobId)
    : '';

const table = (await n8n('GET', `/data-tables?filter=${encodeURIComponent(JSON.stringify({ name: LOG_TABLE }))}`)).data.find((t) => t.name === LOG_TABLE);
const rows = [];
let cursor = null;
do {
  const r = await n8n('GET', `/data-tables/${table.id}/rows?limit=250${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  rows.push(...r.data);
  cursor = r.nextCursor;
} while (cursor);

const ORDER = { Ja: 0, Unsicher: 1, 'manual review': 2, Nein: 3 };
const rank = (r) => (r.status === 'done' || r.status === 'manual_review' ? (ORDER[r.recommendation] ?? 4) : r.status === 'skipped' ? 5 : 6);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const RATING = { met: 'erfüllt', partial: 'teilweise', not_met: 'nicht erfüllt', not_assessable: 'nicht beurteilbar' };
const parse = (j) => {
  try {
    return JSON.parse(j || '[]');
  } catch {
    return [];
  }
};
// Evidence quotes (anonymised) per criterion and flag – no longer in the JOIN note, only here and in the log.
const evidence = (r, sc) => {
  const titles = new Map([...(sc.criteria || []), ...(sc.flags || [])].map((c) => [c.id, c.title]));
  const crit = parse(r.criteriaJson).map((c) => `<li><b>${esc(titles.get(c.id) || c.id)}</b>: ${esc(RATING[c.rating] || c.rating)}${c.evidence ? ` – <i>„${esc(c.evidence)}“</i>` : ''}</li>`);
  const flags = parse(r.flagsJson).filter((f) => f.raised).map((f) => `<li>⚑ <b>${esc(titles.get(f.id) || f.id)}</b>${f.evidence ? ` – <i>„${esc(f.evidence)}“</i>` : ''}</li>`);
  return crit.length || flags.length ? `<details><summary>Belege aus dem Lebenslauf (nur hier, nicht in JOIN)</summary><ul>${[...crit, ...flags].join('')}</ul></details>` : '';
};
const LABEL = { skipped: 'übersprungen (kein Lebenslauf)', error: 'Fehler', reassess: 'wird neu bewertet' };

fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
for (const jobId of jobs) {
  const sc = scorecards[jobId] || { jobTitle: `Stelle ${jobId}` };
  const list = rows.filter((r) => String(r.jobId) === String(jobId)).sort((a, b) => rank(a) - rank(b) || (b.score ?? -1) - (a.score ?? -1) || a.applicationId - b.applicationId);
  const counts = {};
  for (const r of list) {
    const k = r.status === 'done' || r.status === 'manual_review' ? r.recommendation : LABEL[r.status] || r.status;
    counts[k] = (counts[k] || 0) + 1;
  }
  const written = list.filter((r) => r.writeBack).length;
  const anchor = (r) => `a${r.applicationId}`;
  const verdict = (r) => (r.status === 'done' || r.status === 'manual_review' ? r.recommendation : LABEL[r.status] || r.status);
  const tags = (r) => {
    try {
      return JSON.parse(r.tagsJson || '[]').join(', ');
    } catch {
      return '';
    }
  };
  const html = `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>KI-Screening: ${esc(sc.jobTitle)}</title>
<style>
body{font-family:Segoe UI,Arial,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#1f2328}
h1{font-size:22px;margin-bottom:4px} .muted{color:#656d76;font-size:13px}
table{border-collapse:collapse;width:100%;margin:16px 0;font-size:14px} th,td{border-bottom:1px solid #d0d7de;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f6f8fa} td.num{text-align:right}
.v-Ja{color:#1a7f37;font-weight:600} .v-Nein{color:#cf222e;font-weight:600} .v-Unsicher{color:#9a6700;font-weight:600}
section{border-top:2px solid #d0d7de;margin-top:28px;padding-top:8px} pre{white-space:pre-wrap;background:#f6f8fa;padding:12px;border-radius:6px;font-size:13px}
.box{background:#fff8c5;border:1px solid #d4a72c;padding:8px 12px;border-radius:6px;font-size:14px}
</style></head><body>
<h1>KI-Screening: ${esc(sc.jobTitle)}</h1>
<div class="muted">Stelle ${esc(jobId)} · Stand ${esc(new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin' }))} · ${list.length} Bewerbungen im Protokoll · davon in JOIN geschrieben: ${written}</div>
<p class="box">Nur zur Prüfung – keine Entscheidung auf dieser Grundlage. Die Datei enthält Bewertungen von Bewerbungen: nicht weitergeben, nach der Prüfung löschen.${template ? '' : ' Links zu JOIN fehlen noch (JOIN_APP_URL_TEMPLATE in .env nicht gesetzt).'}</p>
<p>${Object.entries(counts)
    .map(([k, v]) => `${esc(k)}: <b>${v}</b>`)
    .join(' · ')}</p>
<table><tr><th>Bewerbung</th><th>Empfehlung</th><th class="num">Score</th><th>Tags</th><th>in JOIN</th><th>Details</th></tr>
${list
  .map(
    (r) =>
      `<tr><td>${link(r) ? `<a href="${esc(link(r))}" target="_blank" rel="noopener">${esc(r.applicationId)} – in JOIN öffnen</a>` : esc(r.applicationId)}</td><td class="v-${esc(String(r.recommendation).replace(/\s/g, ''))}">${esc(verdict(r))}</td><td class="num">${esc(r.score ?? '–')}</td><td>${esc(tags(r))}</td><td>${r.writeBack ? 'ja' : 'nein'}</td><td><a href="#${anchor(r)}">Notiz</a></td></tr>`,
  )
  .join('\n')}
</table>
${list
  .map(
    (r) => `<section id="${anchor(r)}"><h3>Bewerbung ${esc(r.applicationId)} – ${esc(verdict(r))}${r.score != null ? ` (Score ${esc(r.score)})` : ''}</h3>
<div class="muted">${link(r) ? `<a href="${esc(link(r))}" target="_blank" rel="noopener">in JOIN öffnen</a> · ` : ''}Grund: ${esc(r.reason || r.step || '–')} · Modell: ${esc(r.model)} · Prompt: ${esc(r.promptVersion)} · bewertet: ${esc(r.processedAt ? new Date(r.processedAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' }) : '')}${r.errorMessage ? ` · Fehler: ${esc(r.errorMessage)}` : ''}</div>
<pre>${esc(r.noteText || '(keine Notiz)')}</pre>${evidence(r, sc)}</section>`,
  )
  .join('\n')}
</body></html>
`;
  const file = path.join(ROOT, 'data', `pruefbericht-${jobId}.html`);
  fs.writeFileSync(file, html);
  console.log(`Job ${jobId}: ${list.length} rows (${JSON.stringify(counts)}), written to JOIN: ${written}, links: ${template ? 'yes' : 'no'} -> ${path.relative(ROOT, file)}`);
}
