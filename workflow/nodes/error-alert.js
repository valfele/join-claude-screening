// Error workflow "JOIN KI-Screening – Fehlermeldung": the whole run failed (e.g. JOIN not reachable,
// wrong configuration). Sends a short email: workflow, node, technical message – no personal data.
const e = $json.execution || {};
const to = String($env.ALERT_EMAIL || '').trim();
if (!to) return [];
const msg = String((e.error && e.error.message) || 'unbekannter Fehler').slice(0, 300);
return [
  {
    json: {
      to,
      from: String($env.ALERT_FROM || '').trim() || to,
      subject: 'KI-Screening: Lauf abgebrochen',
      text: [
        'Ein Lauf des KI-Screenings ist abgebrochen. In JOIN wurde dabei nichts Unvollständiges geschrieben;',
        'nicht bearbeitete Bewerbungen kommen im nächsten Lauf dran.',
        '',
        `Workflow: ${($json.workflow && $json.workflow.name) || ''}`,
        `Schritt: ${e.lastNodeExecuted || '-'}`,
        `Fehler: ${msg}`,
        `Ausführung: ${e.url || e.id || '-'}`,
      ].join('\n'),
    },
  },
];
