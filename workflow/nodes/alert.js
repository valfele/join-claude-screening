// Node "Fehler-Mail vorbereiten": one email per run if applications ended with status "error".
// Only application ids, job ids, step and a short technical message – no names, no CV text.
// No email if ALERT_EMAIL is not set.
const s = $json;
const to = String($env.ALERT_EMAIL || '').trim();
if (!to || !s.errors || !s.errors.length) return [];
const lines = s.errors.map((e) => `- Bewerbung ${e.applicationId} (Stelle ${e.jobId}), Schritt ${e.step}: ${e.errorMessage}`);
return [
  {
    json: {
      to,
      from: String($env.ALERT_FROM || '').trim() || to,
      subject: `KI-Screening: ${s.errors.length} Fehler im Lauf`,
      text: [
        `Im letzten Lauf des KI-Screenings sind ${s.errors.length} Bewerbung(en) mit Fehler beendet worden.`,
        'In JOIN wurde für diese Bewerbungen nichts geschrieben. Der nächste Lauf versucht es erneut (max. 3 Versuche).',
        '',
        ...lines,
        '',
        'Details: n8n → Overview → Data tables → "KI-Screening Protokoll".',
      ].join('\n'),
    },
  },
];
