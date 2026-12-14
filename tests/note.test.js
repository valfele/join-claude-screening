const test = require('node:test');
const assert = require('node:assert/strict');
const { buildNote, buildManualReviewNote, kiTag, tagsFor, mergeTags, formatDate, NOTE_MAX_LENGTH } = require('../src/note');
const { computeScore } = require('../src/score');
const scorecard = require('../scorecards/test-sales-manager.json');

const assessment = {
  summary: 'Langjährige Erfahrung im B2B-SaaS-Vertrieb.\nKeine Angabe zu Deutschkenntnissen auf C1-Niveau.',
  criteria: [
    { id: 'b2b-sales', rating: 'met', evidence: 'Seit über 6 Jahren im B2B-Neukundenvertrieb' },
    { id: 'german', rating: 'not_assessable', evidence: '' },
    { id: 'saas', rating: 'met', evidence: 'Vertrieb einer SaaS-Lösung für "Mitarbeiter-Benefits"' },
    { id: 'market', rating: 'partial', evidence: 'Corporate-Wellbeing-Plattform' },
    { id: 'region', rating: 'met', evidence: 'Stuttgart' },
    { id: 'non-compete', rating: 'not_met', evidence: '' },
  ],
};

const base = {
  scorecard,
  assessment,
  promptVersion: 'screening-v1',
  model: 'claude-sonnet-test',
  date: new Date('2026-12-11T09:30:00Z'),
};

test('note matches the format from the spec', () => {
  const result = computeScore(scorecard, assessment); // (3+0+2+1+1)/9 = 78, MUST not_assessable -> Unsicher
  assert.deepEqual(result, { score: 78, recommendation: 'Unsicher', reason: 'must_not_assessable' });

  const expected = [
    'KI-Vorabeinschätzung (11.12.2026)',
    'Empfehlung: Unsicher · Score: 78/100',
    'Zusammenfassung: Langjährige Erfahrung im B2B-SaaS-Vertrieb. Keine Angabe zu Deutschkenntnissen auf C1-Niveau. Einschätzung Unsicher, weil das Pflichtkriterium „Deutsch verhandlungssicher“ im Lebenslauf nicht beurteilbar ist.',
    '',
    'Kriterien:',
    '✔ Pflicht – B2B-Neukundenvertrieb >= 3 Jahre: erfüllt',
    '? Pflicht – Deutsch verhandlungssicher: nicht beurteilbar',
    '✔ Subscription-/SaaS-Vertrieb: erfüllt',
    '◐ Markt Corporate Wellbeing / BGM: teilweise',
    '✔ Wohnort im Vertriebsgebiet Süd: erfüllt',
    '✔ Ausschluss – Laufendes Wettbewerbsverbot: trifft nicht zu',
  ].join('\n');

  assert.equal(buildNote({ ...base, result }), expected);
});

test('re-assessment note says "Neubewertung"', () => {
  const result = computeScore(scorecard, assessment);
  const note = buildNote({ ...base, result, reassessment: true });
  assert.match(note.split('\n')[0], /^KI-Vorabeinschätzung – Neubewertung \(11\.12\.2026\)$/);
});

test('date is formatted in Berlin time', () => {
  // 23:30 UTC on 31 Dec = 00:30 on 1 Jan in Berlin
  assert.equal(formatDate(new Date('2026-12-31T23:30:00Z')), '01.01.2027');
});

test('manual review note', () => {
  const note = buildManualReviewNote({ ...base, reason: 'no_text' });
  assert.equal(
    note,
    [
      'KI-Vorabeinschätzung (11.12.2026)',
      'Empfehlung: keine – bitte manuell prüfen',
      'Grund: Aus dem Lebenslauf ließ sich kein Text auslesen (z. B. eingescannte PDF oder Bild).',
    ].join('\n'),
  );
});

test('KI tags carry the job label', () => {
  assert.equal(kiTag('Ja', scorecard), 'KI Test: Ja');
  assert.equal(kiTag('Unsicher', scorecard), 'KI Test: Unsicher');
  assert.equal(kiTag('Nein', scorecard), 'KI Test: Nein');
  assert.equal(kiTag('manual_review', scorecard), 'KI Test: manual review');
  assert.throws(() => kiTag('Vielleicht', scorecard));
  assert.throws(() => kiTag('Ja', {}));
  assert.deepEqual(tagsFor('Ja', scorecard), ['KI Test: Ja']);
});

test('mergeTags replaces only this job\'s KI tag, keeps manual tags and other jobs\' KI tags', () => {
  const senior = { tagLabel: 'Senior', flags: [{ tag: 'KI-Hinweis: Eher Sales Manager' }] };
  const sales = { tagLabel: 'Sales', flags: [{ tag: 'KI-Hinweis: Erfahren – auch für Senior prüfen' }] };
  // candidate applied to both jobs and has been assessed for both
  const existing = ['Top', 'KI Sales: Ja', 'KI Senior: Nein', 'KI-Hinweis: Eher Sales Manager', 'Remote'];
  // re-assessment of the senior job: Unsicher, flag no longer raised
  assert.deepEqual(mergeTags(existing, ['KI Senior: Unsicher'], senior), ['Top', 'KI Sales: Ja', 'Remote', 'KI Senior: Unsicher']);
  // re-assessment of the sales job leaves the senior tags alone
  assert.deepEqual(mergeTags(existing, ['KI Sales: Nein'], sales), [
    'Top',
    'KI Senior: Nein',
    'KI-Hinweis: Eher Sales Manager',
    'Remote',
    'KI Sales: Nein',
  ]);
  // case-insensitive, no duplicates, empty input
  assert.deepEqual(mergeTags(['ki senior: ja'], ['KI Senior: Ja', 'KI Senior: Ja'], senior), ['KI Senior: Ja']);
  assert.deepEqual(mergeTags(undefined, 'KI Senior: Ja', senior), ['KI Senior: Ja']);
});

test('note contains no evidence quotes, no prompt version, no model, no job title, no footer', () => {
  const note = buildNote({ ...base, result: computeScore(scorecard, assessment) });
  for (const c of assessment.criteria) if (c.evidence) assert.ok(!note.includes(c.evidence), c.id);
  assert.doesNotMatch(note, /screening-v1|claude-sonnet-test|Stelle:|Automatisch erstellte|MUST|NICE|EXCLUDE/);
  // EXCLUDE that applies reads "trifft zu" with ✘
  const ex = { ...assessment, criteria: assessment.criteria.map((c) => (c.id === 'non-compete' ? { ...c, rating: 'met' } : c)) };
  assert.match(buildNote({ ...base, assessment: ex, result: computeScore(scorecard, ex) }), /✘ Ausschluss – Laufendes Wettbewerbsverbot: trifft zu/);
});

test('note stays within JOIN\'s 2,500 characters even in the worst case', () => {
  const big = require('../scorecards/sales-manager-digital-health.json'); // all criteria + flag
  const worst = {
    summary: 'z'.repeat(800),
    criteria: big.criteria.map((c) => ({ id: c.id, rating: 'partial', evidence: 'y'.repeat(300) })),
    flags: big.flags.map((f) => ({ id: f.id, raised: true, evidence: 'w'.repeat(300) })),
  };
  const flags = big.flags.map((f) => ({ ...f, evidence: 'w'.repeat(300), neverReject: true }));
  const note = buildNote({ ...base, scorecard: big, assessment: worst, result: computeScore(big, worst), flags });
  assert.ok(note.length <= NOTE_MAX_LENGTH, `note has ${note.length} characters`);
  // all criteria are still listed
  for (const c of big.criteria) assert.ok(note.includes(c.title), c.title);
});

test('manual review note on re-assessment says "Neubewertung"', () => {
  const n = buildManualReviewNote({ scorecard, reason: 'no_text', promptVersion: 'screening-v2', model: 'm', date: new Date('2026-12-11T10:00:00Z'), reassessment: true });
  assert.match(n, /^KI-Vorabeinschätzung – Neubewertung \(11\.12\.2026\)/);
});

test('reason sentence explains every recommendation rule and names the biggest gaps or strengths', () => {
  const { reasonSentence } = require('../src/note.js');
  const sc = {
    thresholds: { yes: 60, unsure: 35 },
    criteria: [
      { id: 'm', type: 'MUST', weight: 3, title: 'Mindestens 3 Jahre B2B-Vertrieb' },
      { id: 'b', type: 'NICE', weight: 4, title: 'Branchenerfahrung: Firmenfitness, BGM' },
      { id: 'w', type: 'NICE', weight: 3, title: 'Vertrieb mit wiederkehrenden Umsätzen' },
      { id: 'f', type: 'NICE', weight: 2, title: 'Führungspotenzial (Head of Sales)' },
      { id: 'e', type: 'NICE', weight: 1, title: 'Englisch fließend (C1)' },
      { id: 'x', type: 'EXCLUDE', weight: 1, title: 'Sucht keine Vollzeitstelle' },
    ],
  };
  const by = (r) => Object.fromEntries(Object.entries(r).map(([id, rating]) => [id, { id, rating }]));
  const base = { m: 'met', b: 'not_met', w: 'partial', f: 'not_assessable', e: 'met', x: 'not_met' };
  assert.equal(
    reasonSentence(sc, by(base), { recommendation: 'Unsicher', score: 50, reason: 'score_unsure' }),
    'Einschätzung Unsicher, weil der Score 50 unter der Ja-Grenze von 60 liegt: Branchenerfahrung nicht erfüllt, Führungspotenzial nicht beurteilbar und Vertrieb mit wiederkehrenden Umsätzen nur teilweise erfüllt.',
  );
  assert.equal(
    reasonSentence(sc, by({ ...base, b: 'met', w: 'met' }), { recommendation: 'Ja', score: 85, reason: 'score_yes' }),
    'Einschätzung Ja, weil der Score 85 die Ja-Grenze von 60 erreicht; erfüllt sind vor allem Branchenerfahrung, Mindestens 3 Jahre B2B-Vertrieb und Vertrieb mit wiederkehrenden Umsätzen.',
  );
  assert.match(reasonSentence(sc, by(base), { recommendation: 'Nein', score: 30, reason: 'score_low' }), /^Einschätzung Nein, weil der Score 30 unter der Grenze von 35 liegt: Branchenerfahrung nicht erfüllt/);
  assert.equal(reasonSentence(sc, by({ ...base, m: 'not_met' }), { recommendation: 'Nein', score: 20, reason: 'must_not_met' }),
    'Einschätzung Nein, weil das Pflichtkriterium „Mindestens 3 Jahre B2B-Vertrieb“ nicht erfüllt ist.');
  assert.equal(reasonSentence(sc, by({ ...base, x: 'met' }), { recommendation: 'Nein', score: 50, reason: 'exclude_met' }),
    'Einschätzung Nein, weil das Ausschlusskriterium „Sucht keine Vollzeitstelle“ zutrifft.');
});
