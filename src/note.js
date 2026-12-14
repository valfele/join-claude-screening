// Candidate note text (German) + KI tag handling for the write-back to JOIN.
// Spec: docs/spec.md -> "Write-back to JOIN". Pure functions, no imports: copied 1:1 into an n8n Code node.

const RATING_LINE = {
  met: { symbol: '✔', label: 'erfüllt' },
  partial: { symbol: '◐', label: 'teilweise' },
  not_met: { symbol: '✘', label: 'nicht erfüllt' },
  not_assessable: { symbol: '?', label: 'nicht beurteilbar' },
};

// Tag suffix per recommendation; full tag = "KI <tagLabel>: <suffix>", e.g. "KI Senior: Ja"
const KI_TAG_SUFFIX = {
  Ja: 'Ja',
  Unsicher: 'Unsicher',
  Nein: 'Nein',
  manual_review: 'manual review',
};

const MANUAL_REVIEW_REASONS = {
  no_cv: 'Kein Lebenslauf vorhanden.',
  no_text: 'Aus dem Lebenslauf ließ sich kein Text auslesen (z. B. eingescannte PDF oder Bild).',
  unsupported_format: 'Das Dateiformat des Lebenslaufs wird nicht unterstützt.',
  claude_error: 'Die KI-Einschätzung ist fehlgeschlagen.',
  invalid_output: 'Die KI-Antwort war ungültig.',
  no_scorecard: 'Für diese Stelle ist keine Scorecard hinterlegt.',
};

// Exclusion criteria read the other way round: "met" is bad.
const EXCLUDE_LINE = {
  met: { symbol: '✘', label: 'trifft zu' },
  partial: { symbol: '◐', label: 'teilweise' },
  not_met: { symbol: '✔', label: 'trifft nicht zu' },
  not_assessable: { symbol: '?', label: 'nicht beurteilbar' },
};

// JOIN limit for candidate notes
const NOTE_MAX_LENGTH = 2500;

// "11.12.2026" in Berlin time
function formatDate(date) {
  return new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date instanceof Date ? date : new Date(date));
}

// Short header (Valentin, 2026-12-14): date only. Prompt version and model stay in the processing log.
function header({ date, reassessment }) {
  const title = reassessment ? 'KI-Vorabeinschätzung – Neubewertung' : 'KI-Vorabeinschätzung';
  return [`${title} (${formatDate(date)})`];
}

// One line per criterion: met / partial / not met, no evidence quotes (they stay in the processing log).
function criterionLine(c, rating) {
  if (c.type === 'EXCLUDE') {
    const { symbol, label } = EXCLUDE_LINE[rating];
    return `${symbol} Ausschluss – ${c.title}: ${label}`;
  }
  const { symbol, label } = RATING_LINE[rating];
  return `${symbol} ${c.type === 'MUST' ? 'Pflicht – ' : ''}${c.title}: ${label}`;
}


// Short criterion name for the reason sentence: "Branchenerfahrung: Firmenfitness, …" -> "Branchenerfahrung".
function shortTitle(title) {
  return String(title).split(':')[0].replace(/\s*\([^)]*\)/g, '').trim();
}

const GAP_LABEL = { not_met: 'nicht erfüllt', partial: 'nur teilweise erfüllt', not_assessable: 'nicht beurteilbar' };
const GAP_POINTS = { not_met: 1, not_assessable: 1, partial: 0.5 };

// "A, B und C"
function joinList(items) {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} und ${items[items.length - 1]}`;
}

/**
 * One sentence why the recommendation came out (Valentin, 2026-12-14). Built from the rule that decided
 * (computeScore reason) and the ratings, so it always matches the recommendation; Claude does not know it.
 */
function reasonSentence(scorecard, byId, result) {
  const rated = (type, r) => scorecard.criteria.find((c) => c.type === type && byId[c.id] && byId[c.id].rating === r);
  const scored = scorecard.criteria.filter((c) => (c.type === 'MUST' || c.type === 'NICE') && byId[c.id]);
  // Biggest point losses first (weight × missing share), scorecard order on ties.
  const gaps = scored
    .filter((c) => GAP_POINTS[byId[c.id].rating])
    .map((c, i) => ({ c, lost: c.weight * GAP_POINTS[byId[c.id].rating], i }))
    .sort((a, b) => b.lost - a.lost || a.i - b.i)
    .slice(0, 3)
    .map(({ c }) => `${shortTitle(c.title)} ${GAP_LABEL[byId[c.id].rating]}`);
  const strengths = scored
    .filter((c) => byId[c.id].rating === 'met')
    .map((c, i) => ({ c, i }))
    .sort((a, b) => b.c.weight - a.c.weight || a.i - b.i)
    .slice(0, 3)
    .map(({ c }) => shortTitle(c.title));
  const t = scorecard.thresholds || {};
  const r = result.recommendation;
  switch (result.reason) {
    case 'exclude_met':
      return `Einschätzung Nein, weil das Ausschlusskriterium „${shortTitle(rated('EXCLUDE', 'met').title)}“ zutrifft.`;
    case 'must_not_met':
      return `Einschätzung Nein, weil das Pflichtkriterium „${shortTitle(rated('MUST', 'not_met').title)}“ nicht erfüllt ist.`;
    case 'must_not_assessable':
      return `Einschätzung Unsicher, weil das Pflichtkriterium „${shortTitle(rated('MUST', 'not_assessable').title)}“ im Lebenslauf nicht beurteilbar ist.`;
    case 'score_yes':
      return `Einschätzung Ja, weil der Score ${result.score} die Ja-Grenze von ${t.yes} erreicht${strengths.length ? `; erfüllt sind vor allem ${joinList(strengths)}` : ''}.`;
    case 'score_unsure':
      return `Einschätzung Unsicher, weil der Score ${result.score} unter der Ja-Grenze von ${t.yes} liegt${gaps.length ? `: ${joinList(gaps)}` : ''}.`;
    case 'score_low':
      return `Einschätzung Nein, weil der Score ${result.score} unter der Grenze von ${t.unsure} liegt${gaps.length ? `: ${joinList(gaps)}` : ''}.`;
    default:
      return `Einschätzung ${r}.`;
  }
}

/**
 * @param {object} p
 * @param {object} p.scorecard     scorecard of the job (jobTitle, criteria)
 * @param {object} p.assessment    validated Claude output { criteria, summary }
 * @param {object} p.result        computeScore() result { score, recommendation }
 * @param {string} [p.promptVersion] not shown in the note (kept in the processing log)
 * @param {string} [p.model]         not shown in the note (kept in the processing log)
 * @param {Date|string} p.date     time of the assessment
 * @param {boolean} [p.reassessment] true for a re-assessment on demand
 * @param {Array} [p.flags]        raisedFlags() result; shown as "Hinweise" block
 * @returns {string} plain-text note, at most 2,500 characters (JOIN limit)
 */
function buildNote({ scorecard, assessment, result, promptVersion, model, date, reassessment = false, flags = [] }) {
  const byId = {};
  for (const item of assessment.criteria) byId[item.id] = item;

  const lines = [
    ...header({ date, reassessment }),
    `Empfehlung: ${result.recommendation} · Score: ${result.score}/100`,
    `Zusammenfassung: ${String(assessment.summary).replace(/\s+/g, ' ').trim()} ${reasonSentence(scorecard, byId, result)}`,
    '',
    'Kriterien:',
  ];
  for (const c of scorecard.criteria) lines.push(criterionLine(c, byId[c.id].rating));
  if (flags.length > 0) {
    lines.push('', 'Hinweise:');
    for (const f of flags) {
      lines.push(`⚑ ${f.title}`);
      if (f.neverReject) lines.push('  → Die Empfehlung bezieht sich nur auf diese Stelle.');
    }
  }
  const note = lines.join('\n');
  // Last resort (only with extreme scorecards or summaries): hard cut at the JOIN limit.
  return note.length <= NOTE_MAX_LENGTH ? note : `${note.slice(0, NOTE_MAX_LENGTH - 1)}…`;
}

/**
 * Note for applications that end in "KI <label>: manual review" (no CV, no text, Claude error, ...).
 * @param {object} p { scorecard, reason: key of MANUAL_REVIEW_REASONS, promptVersion, model, date, reassessment }
 */
function buildManualReviewNote({ scorecard, reason, promptVersion, model, date, reassessment = false }) {
  return [
    ...header({ date, reassessment }),
    'Empfehlung: keine – bitte manuell prüfen',
    `Grund: ${MANUAL_REVIEW_REASONS[reason] || 'Unbekannter Fehler.'}`,
  ].join('\n');
}

/** "KI <tagLabel>: <Ja|Unsicher|Nein|manual review>" for recommendation "Ja" | "Unsicher" | "Nein" | "manual_review". */
function kiTag(recommendation, scorecard) {
  const suffix = KI_TAG_SUFFIX[recommendation];
  if (!suffix) throw new Error(`unknown recommendation: ${recommendation}`);
  if (!scorecard || !scorecard.tagLabel) throw new Error('scorecard.tagLabel missing');
  return `KI ${scorecard.tagLabel}: ${suffix}`;
}

/** All tags to set for an assessment: the job's KI tag plus one KI-Hinweis tag per raised flag. */
function tagsFor(recommendation, scorecard, flags = []) {
  return [kiTag(recommendation, scorecard), ...flags.map((f) => f.tag)];
}

/**
 * Replaces this job's previous tags ("KI <tagLabel>: …" and the job's flag tags) with the new ones.
 * Keeps all other tags: manual tags and other jobs' KI tags.
 * @param {string[]} existingTags tags currently set on the candidate in JOIN
 * @param {string|string[]} newTags tagsFor() result
 * @param {object} scorecard the job's scorecard (tagLabel, flags)
 */
function mergeTags(existingTags, newTags, scorecard) {
  const prefix = `ki ${String(scorecard.tagLabel).toLowerCase()}:`;
  const flagTags = new Set((scorecard.flags || []).map((f) => String(f.tag).trim().toLowerCase()));
  const isThisJobs = (t) => {
    const s = String(t).trim().toLowerCase();
    return s.startsWith(prefix) || flagTags.has(s);
  };
  const others = (existingTags || []).filter((t) => !isThisJobs(t));
  const add = [].concat(newTags).filter(Boolean);
  return [...others, ...add.filter((t, i) => add.indexOf(t) === i)];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    buildNote,
    buildManualReviewNote,
    kiTag,
    tagsFor,
    mergeTags,
    formatDate,
    reasonSentence,
    MANUAL_REVIEW_REASONS,
    NOTE_MAX_LENGTH,
  };
}
