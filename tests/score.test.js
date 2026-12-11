const test = require('node:test');
const assert = require('node:assert/strict');
const { validateScorecard, validateAssessment, computeScore } = require('../src/score');
// test scorecard without its flag: these tests are about criteria only (flags: tests/flags.test.js)
const { flags: _flags, ...scorecard } = require('../scorecards/test-sales-manager.json');

// Build an assessment from { id: rating }
function assessment(ratings, summary = 'Kurze Zusammenfassung.') {
  return {
    summary,
    criteria: Object.entries(ratings).map(([id, rating]) => ({ id, rating, evidence: '' })),
  };
}

const ALL_MET = {
  'b2b-sales': 'met',
  german: 'met',
  saas: 'met',
  market: 'met',
  region: 'met',
  'non-compete': 'not_met',
};

test('example scorecard is valid and has a NICE criterion on region of residence', () => {
  assert.deepEqual(validateScorecard(scorecard), []);
  const region = scorecard.criteria.find((c) => c.id === 'region');
  assert.equal(region.type, 'NICE');
});

test('validateScorecard finds structural errors', () => {
  const bad = {
    criteria: [
      { id: 'a', type: 'MUST', weight: 0, title: 'A' },
      { id: 'a', type: 'MAYBE', weight: 1, title: '' },
    ],
    thresholds: { yes: 30, unsure: 40 },
  };
  const errors = validateScorecard(bad);
  assert.ok(errors.includes('jobId missing'));
  assert.ok(errors.includes('duplicate criterion id: a'));
  assert.ok(errors.some((e) => e.includes('weight')));
  assert.ok(errors.some((e) => e.includes('invalid type')));
  assert.ok(errors.some((e) => e.includes('thresholds')));
});

// Hand calculations. Weights: MUST b2b-sales 3, MUST german 1, NICE saas 2, NICE market 2, NICE region 1 -> sum 9.
// EXCLUDE never counts towards the score.
test('hand calculation 1: everything met -> 100, Ja', () => {
  assert.deepEqual(computeScore(scorecard, assessment(ALL_MET)), { score: 100, recommendation: 'Ja', reason: 'score_yes' });
});

test('hand calculation 2: (3*0.5 + 1*1 + 2*1 + 0 + 0) / 9 = 4.5/9 = 50 -> Unsicher', () => {
  const r = computeScore(
    scorecard,
    assessment({ ...ALL_MET, 'b2b-sales': 'partial', market: 'not_met', region: 'not_assessable' }),
  );
  assert.deepEqual(r, { score: 50, recommendation: 'Unsicher', reason: 'score_unsure' });
});

test('hand calculation 3: (3 + 1 + 2*0.5 + 2*0.5 + 0) / 9 = 6/9 = 66.7 -> 67, Unsicher', () => {
  const r = computeScore(scorecard, assessment({ ...ALL_MET, saas: 'partial', market: 'partial', region: 'not_met' }));
  assert.deepEqual(r, { score: 67, recommendation: 'Unsicher', reason: 'score_unsure' });
});

test('rule order: EXCLUDE met -> Nein, even with score 100', () => {
  const r = computeScore(scorecard, assessment({ ...ALL_MET, 'non-compete': 'met' }));
  assert.deepEqual(r, { score: 100, recommendation: 'Nein', reason: 'exclude_met' });
});

test('rule order: MUST not_met -> Nein, even with high score', () => {
  const r = computeScore(scorecard, assessment({ ...ALL_MET, german: 'not_met' }));
  assert.equal(r.score, 89); // 8/9
  assert.equal(r.recommendation, 'Nein');
  assert.equal(r.reason, 'must_not_met');
});

test('rule order: MUST not_met beats MUST not_assessable', () => {
  const r = computeScore(scorecard, assessment({ ...ALL_MET, german: 'not_met', 'b2b-sales': 'not_assessable' }));
  assert.equal(r.recommendation, 'Nein');
});

test('rule order: MUST not_assessable -> Unsicher, even with score >= 70', () => {
  const r = computeScore(scorecard, assessment({ ...ALL_MET, german: 'not_assessable' }));
  assert.equal(r.score, 89);
  assert.deepEqual([r.recommendation, r.reason], ['Unsicher', 'must_not_assessable']);
});

test('thresholds: exactly 70 -> Ja, exactly 40 -> Unsicher, below 40 -> Nein', () => {
  // weights: MUST m 2, NICE a 3, NICE b 5 -> sum 10
  const sc = {
    jobId: 'x',
    criteria: [
      { id: 'm', type: 'MUST', weight: 2, title: 'M' },
      { id: 'a', type: 'NICE', weight: 3, title: 'A' },
      { id: 'b', type: 'NICE', weight: 5, title: 'B' },
    ],
    thresholds: { yes: 70, unsure: 40 },
  };
  assert.deepEqual(computeScore(sc, assessment({ m: 'met', a: 'not_met', b: 'met' })).score, 70);
  assert.equal(computeScore(sc, assessment({ m: 'met', a: 'not_met', b: 'met' })).recommendation, 'Ja');
  assert.deepEqual(computeScore(sc, assessment({ m: 'partial', a: 'met', b: 'not_met' })), {
    score: 40,
    recommendation: 'Unsicher',
    reason: 'score_unsure',
  });
  assert.deepEqual(computeScore(sc, assessment({ m: 'met', a: 'partial', b: 'not_met' })), {
    score: 35,
    recommendation: 'Nein',
    reason: 'score_low',
  });
});

test('validateAssessment accepts a complete, valid assessment', () => {
  assert.deepEqual(validateAssessment(assessment(ALL_MET), scorecard), []);
});

test('validateAssessment rejects missing, unknown, duplicate and invalid criteria', () => {
  const a = assessment(ALL_MET);
  a.criteria = a.criteria.filter((c) => c.id !== 'region');
  a.criteria.push({ id: 'age', rating: 'met', evidence: '' });
  a.criteria.push({ id: 'saas', rating: 'met', evidence: '' });
  a.criteria[0].rating = 'yes';
  const errors = validateAssessment(a, scorecard);
  assert.ok(errors.includes('criterion not assessed: region'));
  assert.ok(errors.includes('unknown criterion id: age'));
  assert.ok(errors.includes('duplicate criterion id: saas'));
  assert.ok(errors.includes('criterion b2b-sales: invalid rating yes'));
});

test('validateAssessment enforces length limits and required summary', () => {
  const long = assessment(ALL_MET, 'x'.repeat(601));
  long.criteria[0].evidence = 'y'.repeat(301);
  const errors = validateAssessment(long, scorecard);
  assert.ok(errors.includes('summary longer than 600 characters'));
  assert.ok(errors.includes('criterion b2b-sales: evidence longer than 300 characters'));
  assert.ok(validateAssessment(assessment(ALL_MET, ''), scorecard).includes('summary missing'));
  assert.deepEqual(validateAssessment(null, scorecard), ['assessment missing']);
  assert.ok(validateAssessment({ summary: 'x' }, scorecard).includes('criteria missing'));
});
