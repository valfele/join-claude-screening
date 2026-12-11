// Candidate note text (German) + KI tag handling for the write-back to JOIN.
// Spec: docs/spec.md -> "Write-back to JOIN". Pure functions, no imports: copied 1:1 into an n8n Code node.

const RATING_LINE = {
  met: { symbol: '✔', label: 'erfüllt' },
  partial: { symbol: '◐', label: 'teilweise' },
  not_met: { symbol: '✘', label: 'nicht erfüllt' },
  not_assessable: { symbol: '?', label: 'nicht beurteilbar' },
};

const KI_TAGS = {
  Ja: 'KI: Ja',
  Unsicher: 'KI: Unsicher',
  Nein: 'KI: Nein',
  manual_review: 'KI: manual review',
};

const MANUAL_REVIEW_REASONS = {
  no_cv: 'Kein Lebenslauf vorhanden.',
  no_text: 'Aus dem Lebenslauf ließ sich kein Text auslesen (z. B. eingescannte PDF oder Bild).',
  unsupported_format: 'Das Dateiformat des Lebenslaufs wird nicht unterstützt.',
  claude_error: 'Die KI-Einschätzung ist fehlgeschlagen.',
  invalid_output: 'Die KI-Antwort war ungültig.',
  no_scorecard: 'Für diese Stelle ist keine Scorecard hinterlegt.',
};

const FOOTER = 'Hinweis: Automatisch erstellte Empfehlung. Die Entscheidung trifft ein Mensch.';

// "11.12.2026" in Berlin time
function formatDate(date) {
  return new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date instanceof Date ? date : new Date(date));
}

function header({ promptVersion, model, date, reassessment }) {
  const title = reassessment ? 'KI-Vorabeinschätzung – Neubewertung' : 'KI-Vorabeinschätzung';
  return `${title} (${promptVersion}, ${model}, ${formatDate(date)})`;
}

// Evidence on one line, without quotes that would break the "…" wrapper.
function cleanEvidence(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/["“”„]/g, "'")
    .trim();
}

/**
 * @param {object} p
 * @param {object} p.scorecard     scorecard of the job
 * @param {object} p.assessment    validated Claude output { criteria, summary }
 * @param {object} p.result        computeScore() result { score, recommendation }
 * @param {string} p.promptVersion e.g. "screening-v1"
 * @param {string} p.model         Claude model id
 * @param {Date|string} p.date     time of the assessment
 * @param {boolean} [p.reassessment] true for a re-assessment on demand
 * @param {Array} [p.flags]        raisedFlags() result; shown as "Hinweise" block
 * @returns {string} plain-text note
 */
function buildNote({ scorecard, assessment, result, promptVersion, model, date, reassessment = false, flags = [] }) {
  const byId = {};
  for (const item of assessment.criteria) byId[item.id] = item;

  const lines = [
    header({ promptVersion, model, date, reassessment }),
    `Empfehlung: ${result.recommendation} · Score: ${result.score}/100`,
    `Zusammenfassung: ${String(assessment.summary).replace(/\s+/g, ' ').trim()}`,
    '',
    'Kriterien:',
  ];
  for (const c of scorecard.criteria) {
    const item = byId[c.id];
    const { symbol, label } = RATING_LINE[item.rating];
    const evidence = cleanEvidence(item.evidence);
    lines.push(`${symbol} ${c.title} (${c.type}, x${c.weight}): ${label}${evidence ? ` – "${evidence}"` : ''}`);
  }
  if (flags.length > 0) {
    lines.push('', 'Hinweise:');
    for (const f of flags) {
      const evidence = cleanEvidence(f.evidence);
      lines.push(`⚑ ${f.title}${evidence ? ` – "${evidence}"` : ''}`);
      if (f.neverReject) lines.push('  → Die Empfehlung bezieht sich nur auf diese Stelle.');
    }
  }
  lines.push('', FOOTER);
  return lines.join('\n');
}

/**
 * Note for applications that end in "KI: manual review" (no CV, no text, Claude error, ...).
 * @param {object} p { reason: key of MANUAL_REVIEW_REASONS, promptVersion, model, date }
 */
function buildManualReviewNote({ reason, promptVersion, model, date }) {
  return [
    header({ promptVersion, model, date }),
    'Empfehlung: keine – bitte manuell prüfen',
    `Grund: ${MANUAL_REVIEW_REASONS[reason] || 'Unbekannter Fehler.'}`,
    '',
    FOOTER,
  ].join('\n');
}

/** Tag for a recommendation ("Ja" | "Unsicher" | "Nein") or "manual_review". */
function kiTag(recommendation) {
  const tag = KI_TAGS[recommendation];
  if (!tag) throw new Error(`unknown recommendation: ${recommendation}`);
  return tag;
}

/**
 * Replaces all previous "KI:" and "KI-Hinweis:" tags with the new ones, keeps all other tags.
 * @param {string[]} existingTags tags currently set in JOIN
 * @param {string|string[]} newTags the KI tag, optionally followed by KI-Hinweis tags
 */
function mergeTags(existingTags, newTags) {
  const isOurs = (t) => /^KI(?:-Hinweis)?:/i.test(String(t).trim());
  const others = (existingTags || []).filter((t) => !isOurs(t));
  const add = [].concat(newTags).filter(Boolean);
  return [...others, ...add.filter((t, i) => add.indexOf(t) === i)];
}

/** All tags to set for an assessment: the KI tag plus one KI-Hinweis tag per raised flag. */
function tagsFor(recommendation, flags = []) {
  return [kiTag(recommendation), ...flags.map((f) => f.tag)];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildNote, buildManualReviewNote, kiTag, tagsFor, mergeTags, formatDate, MANUAL_REVIEW_REASONS };
}
