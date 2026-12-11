// Node "Fehler beim Laden": the application could not be read from JOIN.
const ctx = $('Einzeln verarbeiten').item.json;
const msg = String(($json.error && ($json.error.message || $json.error)) || $json.message || 'unbekannt').slice(0, 200);
return {
  json: {
    applicationId: ctx.applicationId,
    jobId: ctx.jobId,
    status: 'error',
    step: 'join_application',
    errorMessage: msg,
    attempts: Number(ctx.attempts || 0) + 1,
    mode: String($env.CLAUDE_MODE || 'mock'),
  },
};
