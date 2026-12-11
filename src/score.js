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
  if (!scorecard.jobTitle) errors.push('jobTitle missing');
  if (!/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(scorecard.tagLabel || '')) {
    errors.push('tagLabel missing or invalid (letters, digits, spaces, hyphens)');
  }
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
  if (scorecard.flags !== undefined) {
    if (!Array.isArray(scorecard.flags)) errors.push('flags must be an array');
    else {
      const flagIds = new Set();
      for (const f of scorecard.flags) {
        if (!f.id) errors.push('flag without id');
        if (flagIds.has(f.id) || ids.has(f.id)) errors.push(`duplicate id: ${f.id}`);
        flagIds.add(f.id);
        if (!f.title) errors.push(`flag ${f.id}: title missing`);
        if (!/^KI-Hinweis:\s*\S/.test(f.tag || '')) errors.push(`flag ${f.id}: tag must start with "KI-Hinweis:"`);
      }
    }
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

  // Flags: each scorecard flag exactly once; omitted (or empty) if the scorecard has none.
  const scorecardFlags = scorecard.flags || [];
  const flags = assessment.flags;
  if (scorecardFlags.length === 0) {
    if (Array.isArray(flags) && flags.length > 0) errors.push('flags returned but scorecard has none');
    return errors;
  }
  if (!Array.isArray(flags)) {
    errors.push('flags missing');
    return errors;
  }
  const expectedFlags = new Set(scorecardFlags.map((f) => f.id));
  const seenFlags = new Set();
  for (const item of flags) {
    if (!item || typeof item.id !== 'string') {
      errors.push('flag without id');
      continue;
    }
    if (!expectedFlags.has(item.id)) errors.push(`unknown flag id: ${item.id}`);
    if (seenFlags.has(item.id)) errors.push(`duplicate flag id: ${item.id}`);
    seenFlags.add(item.id);
    if (typeof item.raised !== 'boolean') errors.push(`flag ${item.id}: raised must be true or false`);
    if (typeof item.evidence !== 'string') errors.push(`flag ${item.id}: evidence missing`);
    else if (item.evidence.length > 300) errors.push(`flag ${item.id}: evidence longer than 300 characters`);
  }
  for (const id of expectedFlags) if (!seenFlags.has(id)) errors.push(`flag not assessed: ${id}`);
  return errors;
}

/**
 * Flags Claude marked as raised, with their scorecard definition. Never affects score/recommendation.
 * @returns {Array<{ id, title, tag, neverReject, evidence }>} in scorecard order
 */
function raisedFlags(scorecard, assessment) {
  const byId = {};
  for (const item of assessment.flags || []) byId[item.id] = item;
  return (scorecard.flags || [])
    .filter((f) => byId[f.id] && byId[f.id].raised === true)
    .map((f) => ({ id: f.id, title: f.title, tag: f.tag, neverReject: f.neverReject === true, evidence: byId[f.id].evidence }));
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
  module.exports = { validateScorecard, validateAssessment, computeScore, raisedFlags, RATINGS, POINTS };
}
