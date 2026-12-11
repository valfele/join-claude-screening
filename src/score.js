// Validation of Claude's assessment + score and recommendation.
// Spec: docs/spec.md -> "Claude call" (output schema, score and recommendation).
// Computed in code, not by Claude. Pure functions, no imports: copied 1:1 into an n8n Code node.

const RATINGS = ['met', 'partial', 'not_met', 'not_assessable'];
const POINTS = { met: 1, partial: 0.5, not_met: 0, not_assessable: 0 };
const CRITERION_TYPES = ['MUST', 'NICE', 'EXCLUDE'];

/**
 * Checks a scorecard (maintained by Valentin) for structural errors.
 * @returns {string[]} list of errors, empty if valid
 */
function validateScorecard(scorecard) {
  const errors = [];
  if (!scorecard || typeof scorecard !== 'object') return ['scorecard missing'];
  if (!scorecard.jobId) errors.push('jobId missing');
  if (!Array.isArray(scorecard.criteria) || scorecard.criteria.length === 0) {
    errors.push('criteria missing');
    return errors;
  }
  const ids = new Set();
  for (const c of scorecard.criteria) {
    if (!c.id) errors.push('criterion without id');
    if (ids.has(c.id)) errors.push(`duplicate criterion id: ${c.id}`);
    ids.add(c.id);
    if (!CRITERION_TYPES.includes(c.type)) errors.push(`criterion ${c.id}: invalid type ${c.type}`);
    if (!(typeof c.weight === 'number' && c.weight > 0)) errors.push(`criterion ${c.id}: weight must be > 0`);
    if (!c.title) errors.push(`criterion ${c.id}: title missing`);
  }
  if (!scorecard.criteria.some((c) => c.type === 'MUST' || c.type === 'NICE')) {
    errors.push('at least one MUST or NICE criterion required');
  }
  const t = scorecard.thresholds || {};
  if (!(typeof t.yes === 'number' && typeof t.unsure === 'number' && t.yes >= t.unsure)) {
    errors.push('thresholds.yes and thresholds.unsure must be numbers with yes >= unsure');
  }
  return errors;
}

/**
 * Validates Claude's tool input against the output schema and the scorecard:
 * every scorecard criterion exactly once, no unknown ids, valid ratings, length limits.
 * @returns {string[]} list of errors, empty if valid
 */
function validateAssessment(assessment, scorecard) {
  const errors = [];
  if (!assessment || typeof assessment !== 'object') return ['assessment missing'];
  if (typeof assessment.summary !== 'string' || !assessment.summary.trim()) errors.push('summary missing');
  else if (assessment.summary.length > 600) errors.push('summary longer than 600 characters');
  if (!Array.isArray(assessment.criteria)) {
    errors.push('criteria missing');
    return errors;
  }
  const expected = new Set(scorecard.criteria.map((c) => c.id));
  const seen = new Set();
  for (const item of assessment.criteria) {
    if (!item || typeof item.id !== 'string') {
      errors.push('criterion without id');
      continue;
    }
    if (!expected.has(item.id)) errors.push(`unknown criterion id: ${item.id}`);
    if (seen.has(item.id)) errors.push(`duplicate criterion id: ${item.id}`);
    seen.add(item.id);
    if (!RATINGS.includes(item.rating)) errors.push(`criterion ${item.id}: invalid rating ${item.rating}`);
    if (typeof item.evidence !== 'string') errors.push(`criterion ${item.id}: evidence missing`);
    else if (item.evidence.length > 300) errors.push(`criterion ${item.id}: evidence longer than 300 characters`);
  }
  for (const id of expected) if (!seen.has(id)) errors.push(`criterion not assessed: ${id}`);
  return errors;
}

/**
 * Score + recommendation per spec. Expects a validated assessment.
 * @returns {{ score: number, recommendation: 'Ja'|'Unsicher'|'Nein', reason: string }}
 *   reason: which rule decided (for the processing log)
 */
function computeScore(scorecard, assessment) {
  const rating = {};
  for (const item of assessment.criteria) rating[item.id] = item.rating;

  let points = 0;
  let weights = 0;
  for (const c of scorecard.criteria) {
    if (c.type !== 'MUST' && c.type !== 'NICE') continue;
    points += POINTS[rating[c.id]] * c.weight;
    weights += c.weight;
  }
  const score = weights > 0 ? Math.round((points / weights) * 100) : 0;

  const is = (type, r) => scorecard.criteria.some((c) => c.type === type && rating[c.id] === r);
  const { yes, unsure } = scorecard.thresholds;

  let recommendation;
  let reason;
  if (is('EXCLUDE', 'met')) [recommendation, reason] = ['Nein', 'exclude_met'];
  else if (is('MUST', 'not_met')) [recommendation, reason] = ['Nein', 'must_not_met'];
  else if (is('MUST', 'not_assessable')) [recommendation, reason] = ['Unsicher', 'must_not_assessable'];
  else if (score >= yes) [recommendation, reason] = ['Ja', 'score_yes'];
  else if (score >= unsure) [recommendation, reason] = ['Unsicher', 'score_unsure'];
  else [recommendation, reason] = ['Nein', 'score_low'];

  return { score, recommendation, reason };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { validateScorecard, validateAssessment, computeScore, RATINGS, POINTS };
}
