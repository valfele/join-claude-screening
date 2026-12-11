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

const FOOTER = 'Hinweis: Automatisch erstellte Empfehlung. Die Entscheidung trifft ein Mensch.';

// JOIN limit for candidate notes
const NOTE_MAX_LENGTH = 2500;
// Evidence length in the note; shortened further if the note would exceed the JOIN limit
const EVIDENCE_LENGTHS = [100, 50, 0];

// "11.12.2026" in Berlin time
function formatDate(date) {
  return new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date instanceof Date ? date : new Date(date));
}

function header({ promptVersion, model, date, reassessment, jobTitle }) {
  const title = reassessment ? 'KI-Vorabeinschätzung – Neubewertung' : 'KI-Vorabeinschätzung';
  return [`${title} (${promptVersion}, ${model}, ${formatDate(date)})`, `Stelle: ${jobTitle}`];
}

// Evidence on one line, without quotes that would break the "…" wrapper, at most maxLength characters.
function cleanEvidence(s, maxLength) {
  const text = String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/["“”„]/g, "'")
    .trim();
  if (maxLength === 0) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}

const withEvidence = (text, evidence) => (evidence ? `${text} – "${evidence}"` : text);

/**
 * @param {object} p
 * @param {object} p.scorecard     scorecard of the job (jobTitle, criteria)
 * @param {object} p.assessment    validated Claude output { criteria, summary }
 * @param {object} p.result        computeScore() result { score, recommendation }
 * @param {string} p.promptVersion e.g. "screening-v1"
 * @param {string} p.model         Claude model id
 * @param {Date|string} p.date     time of the assessment
 * @param {boolean} [p.reassessment] true for a re-assessment on demand
 * @param {Array} [p.flags]        raisedFlags() result; shown as "Hinweise" block
 * @returns {string} plain-text note, at most 2,500 characters (JOIN limit)
 */
function buildNote({ scorecard, assessment, result, promptVersion, model, date, reassessment = false, flags = [] }) {
  const byId = {};
  for (const item of assessment.criteria) byId[item.id] = item;

  const build = (maxEvidence) => {
    const lines = [
      ...header({ promptVersion, model, date, reassessment, jobTitle: scorecard.jobTitle }),
      `Empfehlung: ${result.recommendation} · Score: ${result.score}/100`,
      `Zusammenfassung: ${String(assessment.summary).replace(/\s+/g, ' ').trim()}`,
      '',
      'Kriterien:',
    ];
    for (const c of scorecard.criteria) {
      const item = byId[c.id];
      const { symbol, label } = RATING_LINE[item.rating];
      lines.push(withEvidence(`${symbol} ${c.title} (${c.type}, x${c.weight}): ${label}`, cleanEvidence(item.evidence, maxEvidence)));
    }
    if (flags.length > 0) {
      lines.push('', 'Hinweise:');
      for (const f of flags) {
        lines.push(withEvidence(`⚑ ${f.title}`, cleanEvidence(f.evidence, maxEvidence)));
        if (f.neverReject) lines.push('  → Die Empfehlung bezieht sich nur auf diese Stelle.');
      }
    }
    lines.push('', FOOTER);
    return lines.join('\n');
  };

  let note = '';
  for (const maxEvidence of EVIDENCE_LENGTHS) {
    note = build(maxEvidence);
    if (note.length <= NOTE_MAX_LENGTH) return note;
  }
  // Last resort (only with extreme scorecards): hard cut, footer kept.
  return `${note.slice(0, NOTE_MAX_LENGTH - FOOTER.length - 3)}…\n\n${FOOTER}`;
}

/**
 * Note for applications that end in "KI <label>: manual review" (no CV, no text, Claude error, ...).
 * @param {object} p { scorecard, reason: key of MANUAL_REVIEW_REASONS, promptVersion, model, date, reassessment }
 */
function buildManualReviewNote({ scorecard, reason, promptVersion, model, date, reassessment = false }) {
  return [
    ...header({ promptVersion, model, date, reassessment, jobTitle: scorecard.jobTitle }),
    'Empfehlung: keine – bitte manuell prüfen',
    `Grund: ${MANUAL_REVIEW_REASONS[reason] || 'Unbekannter Fehler.'}`,
    '',
    FOOTER,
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
    MANUAL_REVIEW_REASONS,
    NOTE_MAX_LENGTH,
  };
}
