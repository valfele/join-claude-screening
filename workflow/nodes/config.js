// Node "Konfiguration": checks settings and scorecards, one item per allowed job.
// Stops the run (error) on any configuration problem – nothing is processed then.
// @include src/score.js
const SCORECARDS = /* @scorecards */ {};

const allow = String($env.JOIN_JOB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
if (!allow.length) throw new Error('JOIN_JOB_IDS ist leer – keine Stelle freigegeben.');
const mode = String($env.CLAUDE_MODE || 'mock').trim();
if (!['mock', 'live'].includes(mode)) throw new Error('CLAUDE_MODE muss "mock" oder "live" sein.');
if (mode === 'live' && !String($env.ANTHROPIC_MODEL || '').trim()) throw new Error('ANTHROPIC_MODEL fehlt (CLAUDE_MODE=live).');
const thinking = String($env.CLAUDE_THINKING || 'off').trim();
if (!['off', 'low', 'medium', 'high'].includes(thinking)) throw new Error('CLAUDE_THINKING muss off, low, medium oder high sein.');
const start = String($env.SCREENING_START_DATE || '').trim();
if (start && Number.isNaN(Date.parse(start))) throw new Error('SCREENING_START_DATE ist kein gültiges Datum (z. B. 2026-12-01).');

return allow.map((jobId) => {
  const scorecard = SCORECARDS[jobId];
  if (!scorecard) throw new Error(`Keine Scorecard für Stelle ${jobId} hinterlegt.`);
  const errors = validateScorecard(scorecard);
  if (errors.length) throw new Error(`Scorecard für Stelle ${jobId} ungültig: ${errors.join('; ')}`);
  return { json: { jobId, createdAfter: start ? new Date(start).toISOString() : '', scorecard } };
});
