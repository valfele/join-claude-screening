// Node "Fehlermeldung vorbereiten": one Teams message per run in which at least one application was processed
// (new assessment, stored result written, or error). Runs without new applications send nothing.
// Content: job title, counts per recommendation, written to JOIN or not, Claude usage, error ids – no names, no CV text.
// No message if TEAMS_WEBHOOK_URL is not set.
// @include src/teams.js
const s = $('Lauf-Zusammenfassung').first().json; // the report nodes sit in between
if (!String($env.TEAMS_WEBHOOK_URL || '').trim() || !Number(s.processed)) return [];
const ORDER = ['Ja', 'Unsicher', 'Nein', 'manual review', 'skipped', 'reassess', 'error'];
const NAME = { 'manual review': 'manuell prüfen', skipped: 'übersprungen (kein Lebenslauf)', error: 'Fehler' };
const writeBack = String($env.WRITE_BACK || 'false').trim() === 'true';
const dryRun = new Set(String($env.DRY_RUN_JOB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)); // jobs still in the dry run: never written
const assessed = Object.values(s.byJob || {}).reduce((n, j) => n + j.assessed, 0);
const errors = s.errors || [];

const lines = [];
for (const [jobId, j] of Object.entries(s.byJob || {})) {
  const parts = Object.entries(j.results)
    .sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]))
    .map(([k, v]) => `${NAME[k] || k} ${v}`);
  if (j.assessed) lines.push(`- ${j.jobTitle}: ${j.assessed} geprüft – ${parts.join(' · ')}`);
  if (j.storedWrites) lines.push(`- ${j.jobTitle}: ${j.storedWrites} Ergebnis(se) aus dem Probelauf nach JOIN geschrieben`);
  lines.push(
    writeBack && !dryRun.has(jobId)
      ? '  Notiz und KI-Tag stehen in JOIN beim Kandidaten. Die Entscheidung trifft ein Mensch.'
      : '  Probelauf: in JOIN wurde nichts geschrieben, die Ergebnisse stehen nur im Protokoll und im Prüfbericht.',
  );
}
if (s.claudeCalls) lines.push(`Claude: ${s.claudeCalls} Aufruf(e), ca. ${(((s.tokensIn * 2 + s.tokensOut * 10) / 1e6) * 100).toFixed(0)} Cent`);
if (errors.length) {
  lines.push('Fehler – für diese Bewerbungen wurde nichts geschrieben, der nächste Lauf versucht es erneut (max. 3 Versuche):');
  lines.push(...errors.map((e) => `- Bewerbung ${e.applicationId} (Stelle ${e.jobId}), Schritt ${e.step}: ${e.errorMessage}`));
}
lines.push('Details: n8n → Overview → Data tables → "KI-Screening Protokoll".');

const title = [
  assessed ? `${assessed} neue Bewerbung${assessed === 1 ? '' : 'en'} geprüft` : `${s.storedWrites || 0} Ergebnis(se) nach JOIN geschrieben`,
  errors.length ? `${errors.length} Fehler` : '',
]
  .filter(Boolean)
  .join(' – ');
return [{ json: { payload: teamsPayload(`KI-Screening: ${title}`, lines) } }];
