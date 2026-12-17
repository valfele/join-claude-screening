// Flags (KI-Hinweis tags) and per-job thresholds. Spec: "Flags", "Scorecard format".
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateScorecard, validateAssessment, computeScore, raisedFlags } = require('../src/score');
const { buildNote, tagsFor, mergeTags } = require('../src/note');
const senior = require('../scorecards/senior-sales-manager-digital-health.json');
// a scorecard WITHOUT flags (copy of the test scorecard, flags removed)
const { flags: _testFlags, ...testJob } = require('../scorecards/test-sales-manager.json');

// Assessment for the senior scorecard: every criterion with the given default rating, overrides per id.
function seniorAssessment(overrides = {}, flagRaised = false, flagEvidence = '') {
  return {
    summary: 'Kurze Zusammenfassung.',
    criteria: senior.criteria.map((c) => ({
      id: c.id,
      rating: overrides[c.id] || (c.type === 'EXCLUDE' ? 'not_met' : 'met'),
      evidence: '',
    })),
    flags: [{ id: 'eher-sales-manager', raised: flagRaised, evidence: flagEvidence }],
  };
}

test('flag does not change score or recommendation (neverReject: recommendation stays Nein)', () => {
  const without = seniorAssessment({ 'b2b-vertrieb-3-jahre': 'not_met' }, false);
  const withFlag = seniorAssessment({ 'b2b-vertrieb-3-jahre': 'not_met' }, true, '2 Jahre Inside Sales');
  assert.deepEqual(validateAssessment(withFlag, senior), []);
  const a = computeScore(senior, without);
  const b = computeScore(senior, withFlag);
  assert.deepEqual(a, b);
  assert.equal(b.recommendation, 'Nein'); // MUST not met
  assert.equal(b.score, 90); // (30 - 3) / 30 = 0.9
});

test('raised flag -> KI-Hinweis tag in addition to the KI tag', () => {
  const assessment = seniorAssessment({ 'b2b-vertrieb-3-jahre': 'not_met' }, true, '2 Jahre Inside Sales');
  const flags = raisedFlags(senior, assessment);
  assert.deepEqual(flags, [
    {
      id: 'eher-sales-manager',
      title: 'Weniger als 3 Jahre B2B-Vertrieb',
      tag: 'KI-Hinweis: Eher Sales Manager',
      neverReject: true,
      evidence: '2 Jahre Inside Sales',
    },
  ]);
  assert.deepEqual(tagsFor('Nein', senior, flags), ['KI Senior: Nein', 'KI-Hinweis: Eher Sales Manager']);
});

test('flag not raised -> no hint tag, no Hinweise block', () => {
  const assessment = seniorAssessment({}, false);
  const flags = raisedFlags(senior, assessment);
  assert.deepEqual(flags, []);
  assert.deepEqual(tagsFor('Ja', senior, flags), ['KI Senior: Ja']);
  const note = buildNote({
    scorecard: senior,
    assessment,
    result: computeScore(senior, assessment),
    promptVersion: 'screening-v1',
    model: 'm',
    date: new Date('2026-12-11T10:00:00Z'),
    flags,
  });
  assert.doesNotMatch(note, /Hinweise:/);
});

test('note ends with the Hinweise block (flag title, no evidence), incl. "nur auf diese Stelle" for neverReject', () => {
  const assessment = seniorAssessment({ 'b2b-vertrieb-3-jahre': 'not_met' }, true, '2 Jahre Inside Sales');
  const note = buildNote({
    scorecard: senior,
    assessment,
    result: computeScore(senior, assessment),
    promptVersion: 'screening-v1',
    model: 'm',
    date: new Date('2026-12-11T10:00:00Z'),
    flags: raisedFlags(senior, assessment),
  });
  assert.match(
    note,
    /\n\nHinweise:\n⚑ Weniger als 3 Jahre B2B-Vertrieb\n  → Die Empfehlung bezieht sich nur auf diese Stelle\.$/,
  );
});

test('flag without neverReject has no "nur auf diese Stelle" line', () => {
  const sc = { ...senior, flags: [{ ...senior.flags[0], neverReject: false }] };
  const assessment = seniorAssessment({}, true, '');
  const note = buildNote({
    scorecard: sc,
    assessment,
    result: computeScore(sc, assessment),
    promptVersion: 'screening-v1',
    model: 'm',
    date: new Date(),
    flags: raisedFlags(sc, assessment),
  });
  assert.match(note, /⚑ Weniger als 3 Jahre B2B-Vertrieb$/);
  assert.doesNotMatch(note, /nur auf diese Stelle/);
});

test('re-run replaces this job\'s KI and KI-Hinweis tags, keeps other tags', () => {
  const existing = ['Top', 'KI Senior: Nein', 'KI-Hinweis: Eher Sales Manager', 'Remote'];
  assert.deepEqual(mergeTags(existing, ['KI Senior: Ja'], senior), ['Top', 'Remote', 'KI Senior: Ja']);
  assert.deepEqual(mergeTags(existing, tagsFor('Nein', senior, raisedFlags(senior, seniorAssessment({}, true))), senior), [
    'Top',
    'Remote',
    'KI Senior: Nein',
    'KI-Hinweis: Eher Sales Manager',
  ]);
});

test('validateAssessment checks flags against the scorecard', () => {
  const missing = seniorAssessment();
  delete missing.flags;
  assert.ok(validateAssessment(missing, senior).includes('flags missing'));

  const wrong = seniorAssessment();
  wrong.flags = [
    { id: 'eher-sales-manager', raised: 'yes', evidence: '' },
    { id: 'eher-sales-manager', raised: true, evidence: '' },
    { id: 'gibt-es-nicht', raised: true, evidence: 'x'.repeat(301) },
  ];
  const errors = validateAssessment(wrong, senior);
  assert.ok(errors.includes('flag eher-sales-manager: raised must be true or false'));
  assert.ok(errors.includes('duplicate flag id: eher-sales-manager'));
  assert.ok(errors.includes('unknown flag id: gibt-es-nicht'));
  assert.ok(errors.includes('flag gibt-es-nicht: evidence longer than 300 characters'));

  const notAssessed = seniorAssessment();
  notAssessed.flags = [];
  assert.ok(validateAssessment(notAssessed, senior).includes('flag not assessed: eher-sales-manager'));
});

test('scorecard without flags: flags may be omitted or empty, but not filled', () => {
  const base = {
    summary: 'x',
    criteria: testJob.criteria.map((c) => ({ id: c.id, rating: 'met', evidence: '' })),
  };
  assert.deepEqual(validateAssessment(base, testJob), []);
  assert.deepEqual(validateAssessment({ ...base, flags: [] }, testJob), []);
  assert.ok(
    validateAssessment({ ...base, flags: [{ id: 'a', raised: true, evidence: '' }] }, testJob).includes(
      'flags returned but scorecard has none',
    ),
  );
});

test('validateScorecard: flag tag must start with "KI-Hinweis:", ids unique', () => {
  const bad = {
    ...senior,
    flags: [
      { id: 'f1', title: 'F', tag: 'KI: Eher Sales Manager' },
      { id: 'branchenerfahrung', title: 'G', tag: 'KI-Hinweis: G' },
    ],
  };
  const errors = validateScorecard(bad);
  assert.ok(errors.includes('flag f1: tag must start with "KI-Hinweis:"'));
  assert.ok(errors.includes('duplicate id: branchenerfahrung'));
});

test('thresholds are per job: same ratings, different thresholds -> different recommendation', () => {
  // score 90 with the senior scorecard (see above) but MUST met this time: rate b2b met, wiederkehrende-umsaetze not_met
  const assessment = seniorAssessment({ 'wiederkehrende-umsaetze': 'not_met' }); // (30 - 3) / 30 = 90
  assert.equal(computeScore(senior, assessment).score, 90);
  assert.equal(computeScore(senior, assessment).recommendation, 'Ja'); // yes: 52
  const stricter = { ...senior, thresholds: { yes: 95, unsure: 85 } };
  assert.equal(computeScore(stricter, assessment).recommendation, 'Unsicher');
  const strictest = { ...senior, thresholds: { yes: 98, unsure: 95 } };
  assert.deepEqual(computeScore(strictest, assessment), { score: 90, recommendation: 'Nein', reason: 'score_low' });
});

test('both live jobs: German below C2 and residence outside Germany are exclusions (Nein, named in the summary), short job stays lower the score', () => {
  const { buildNote } = require('../src/note');
  for (const sc of [senior, require('../scorecards/sales-manager-digital-health.json')]) {
    const rate = (o) => ({
      summary: 'Kurze Zusammenfassung.',
      criteria: sc.criteria.map((c) => ({ id: c.id, rating: o[c.id] || (c.type === 'EXCLUDE' ? 'not_met' : 'met'), evidence: '' })),
      flags: (sc.flags || []).map((f) => ({ id: f.id, raised: false, evidence: '' })),
    });
    const german = rate({ 'deutsch-unter-c2': 'met' });
    assert.deepEqual(validateAssessment(german, sc), []);
    const r = computeScore(sc, german);
    assert.deepEqual([r.recommendation, r.reason], ['Nein', 'exclude_met']);
    const note = buildNote({ scorecard: sc, assessment: german, result: r, date: '2026-12-15T10:00:00Z' });
    assert.match(note, /Einschätzung Nein, weil das Ausschlusskriterium „Deutsch unter Muttersprache\/C2“ zutrifft\./);
    assert.match(note, /✘ Ausschluss – Deutsch unter Muttersprache\/C2: trifft zu/);
    // not stated -> no exclusion
    assert.notEqual(computeScore(sc, rate({ 'deutsch-unter-c2': 'not_assessable' })).reason, 'exclude_met');
    const abroad = computeScore(sc, rate({ 'wohnort-ausserhalb-deutschland': 'met' }));
    assert.deepEqual([abroad.recommendation, abroad.reason], ['Nein', 'exclude_met']);
    assert.notEqual(computeScore(sc, rate({ 'wohnort-ausserhalb-deutschland': 'partial' })).reason, 'exclude_met'); // move to Germany planned
    // frequent job changes lower the score
    const stable = computeScore(sc, rate({})).score;
    assert.ok(computeScore(sc, rate({ 'verweildauer-stabil': 'not_met' })).score < stable);
    assert.ok(computeScore(sc, rate({ 'verweildauer-stabil': 'partial' })).score < stable);
  }
});
