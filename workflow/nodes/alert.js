// Node "Fehlermeldung vorbereiten": one Teams message per run if applications ended with status "error".
// Only application ids, job ids, step and a short technical message – no names, no CV text.
// No message if TEAMS_WEBHOOK_URL is not set.
// @include src/teams.js
const s = $json;
if (!String($env.TEAMS_WEBHOOK_URL || '').trim() || !s.errors || !s.errors.length) return [];
const lines = s.errors.map((e) => `- Bewerbung ${e.applicationId} (Stelle ${e.jobId}), Schritt ${e.step}: ${e.errorMessage}`);
return [
  {
    json: {
      payload: teamsPayload(`KI-Screening: ${s.errors.length} Fehler im Lauf`, [
        'In JOIN wurde für diese Bewerbungen nichts geschrieben. Der nächste Lauf versucht es erneut (max. 3 Versuche).',
        ...lines,
        'Details: n8n → Overview → Data tables → "KI-Screening Protokoll".',
      ]),
    },
  },
];
