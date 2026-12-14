// Node "Lauf-Zusammenfassung": counts per status and Claude usage of this run (no personal data).
const rows = $input.all().map((i) => i.json);
const byStatus = {};
for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
const live = rows.filter((r) => r.mode === 'live' && !r.storedWrite); // stored results were assessed (and paid) in an earlier run
return [
  {
    json: {
      processed: rows.length,
      byStatus,
      storedWrites: rows.filter((r) => r.storedWrite).length,
      claudeCalls: live.filter((r) => Number(r.tokensIn) > 0).length,
      tokensIn: live.reduce((s, r) => s + Number(r.tokensIn || 0), 0),
      tokensOut: live.reduce((s, r) => s + Number(r.tokensOut || 0), 0),
      // for the alert email: ids and step only, no personal data
      errors: rows
        .filter((r) => r.status === 'error')
        .map((r) => ({ applicationId: r.applicationId, jobId: r.jobId, step: r.step, errorMessage: String(r.errorMessage || '').slice(0, 200) })),
    },
  },
];
