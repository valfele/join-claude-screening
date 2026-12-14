// Node "Lauf-Zusammenfassung": counts per status/job and Claude usage of this run (no personal data).
const rows = $input.all().map((i) => i.json);
const titles = new Map($('Konfiguration').all().map((i) => [String(i.json.jobId), i.json.scorecard.jobTitle]));
const byStatus = {};
for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
const label = (r) => (r.status === 'done' || r.status === 'manual_review' ? r.recommendation : r.status);
const byJob = {};
for (const r of rows) {
  const j = (byJob[String(r.jobId)] ||= { jobTitle: titles.get(String(r.jobId)) || `Stelle ${r.jobId}`, assessed: 0, storedWrites: 0, written: 0, results: {} });
  if (r.storedWrite) j.storedWrites += 1;
  else {
    j.assessed += 1;
    j.results[label(r)] = (j.results[label(r)] || 0) + 1;
  }
  if (r.writeBack) j.written += 1;
}
const live = rows.filter((r) => r.mode === 'live' && !r.storedWrite); // stored results were assessed (and paid) in an earlier run
return [
  {
    json: {
      processed: rows.length,
      byStatus,
      byJob,
      storedWrites: rows.filter((r) => r.storedWrite).length,
      claudeCalls: live.filter((r) => Number(r.tokensIn) > 0).length,
      tokensIn: live.reduce((s, r) => s + Number(r.tokensIn || 0), 0),
      tokensOut: live.reduce((s, r) => s + Number(r.tokensOut || 0), 0),
      // for the Teams message: ids and step only, no personal data
      errors: rows
        .filter((r) => r.status === 'error')
        .map((r) => ({ applicationId: r.applicationId, jobId: r.jobId, step: r.step, errorMessage: String(r.errorMessage || '').slice(0, 200) })),
    },
  },
];
