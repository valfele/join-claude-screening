const test = require('node:test');
const assert = require('node:assert/strict');
const { buildNote, buildManualReviewNote, kiTag, mergeTags, formatDate } = require('../src/note');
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
    'KI-Vorabeinschätzung (screening-v1, claude-sonnet-test, 11.12.2026)',
    'Empfehlung: Unsicher · Score: 78/100',
    'Zusammenfassung: Langjährige Erfahrung im B2B-SaaS-Vertrieb. Keine Angabe zu Deutschkenntnissen auf C1-Niveau.',
    '',
    'Kriterien:',
    '✔ B2B-Neukundenvertrieb >= 3 Jahre (MUST, x3): erfüllt – "Seit über 6 Jahren im B2B-Neukundenvertrieb"',
    '? Deutsch verhandlungssicher (MUST, x1): nicht beurteilbar',
    "✔ Subscription-/SaaS-Vertrieb (NICE, x2): erfüllt – \"Vertrieb einer SaaS-Lösung für 'Mitarbeiter-Benefits'\"",
    '◐ Markt Corporate Wellbeing / BGM (NICE, x2): teilweise – "Corporate-Wellbeing-Plattform"',
    '✔ Wohnort im Vertriebsgebiet Süd (NICE, x1): erfüllt – "Stuttgart"',
    '✘ Laufendes Wettbewerbsverbot (EXCLUDE, x1): nicht erfüllt',
    '',
    'Hinweis: Automatisch erstellte Empfehlung. Die Entscheidung trifft ein Mensch.',
  ].join('\n');

  assert.equal(buildNote({ ...base, result }), expected);
});

test('re-assessment note says "Neubewertung"', () => {
  const result = computeScore(scorecard, assessment);
  const note = buildNote({ ...base, result, reassessment: true });
  assert.match(note.split('\n')[0], /^KI-Vorabeinschätzung – Neubewertung \(screening-v1, claude-sonnet-test, 11\.12\.2026\)$/);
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
      'KI-Vorabeinschätzung (screening-v1, claude-sonnet-test, 11.12.2026)',
      'Empfehlung: keine – bitte manuell prüfen',
      'Grund: Aus dem Lebenslauf ließ sich kein Text auslesen (z. B. eingescannte PDF oder Bild).',
      '',
      'Hinweis: Automatisch erstellte Empfehlung. Die Entscheidung trifft ein Mensch.',
    ].join('\n'),
  );
});

test('KI tags', () => {
  assert.equal(kiTag('Ja'), 'KI: Ja');
  assert.equal(kiTag('Unsicher'), 'KI: Unsicher');
  assert.equal(kiTag('Nein'), 'KI: Nein');
  assert.equal(kiTag('manual_review'), 'KI: manual review');
  assert.throws(() => kiTag('Vielleicht'));
});

test('mergeTags replaces previous KI tag and keeps all other tags', () => {
  assert.deepEqual(mergeTags(['Top', 'KI: Nein', 'Remote'], 'KI: Ja'), ['Top', 'Remote', 'KI: Ja']);
  assert.deepEqual(mergeTags([], 'KI: Unsicher'), ['KI: Unsicher']);
  assert.deepEqual(mergeTags(undefined, 'KI: Ja'), ['KI: Ja']);
});
