// Error workflow "JOIN KI-Screening – Fehlermeldung": the whole run failed (e.g. JOIN not reachable,
// wrong configuration). Short Teams message: workflow, node, technical message – no personal data.
// @include src/teams.js
const e = $json.execution || {};
if (!String($env.TEAMS_WEBHOOK_URL || '').trim()) return [];
const msg = String((e.error && e.error.message) || 'unbekannter Fehler').slice(0, 300);
return [
  {
    json: {
      payload: teamsPayload('KI-Screening: Lauf abgebrochen', [
        'In JOIN wurde dabei nichts Unvollständiges geschrieben; nicht bearbeitete Bewerbungen kommen im nächsten Lauf dran.',
        `Schritt: ${e.lastNodeExecuted || '-'}`,
        `Fehler: ${msg}`,
        `Ausführung: ${e.url || e.id || '-'}`,
      ]),
    },
  },
];
