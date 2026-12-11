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
    'KI-Vorabeinschätzung (screening-v1, claude-sonnet-test, 11.12.2026)',
    'Stelle: Test Sales Manager (m/w/d)',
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
      'Stelle: Test Sales Manager (m/w/d)',
      'Empfehlung: keine – bitte manuell prüfen',
      'Grund: Aus dem Lebenslauf ließ sich kein Text auslesen (z. B. eingescannte PDF oder Bild).',
      '',
      'Hinweis: Automatisch erstellte Empfehlung. Die Entscheidung trifft ein Mensch.',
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

test('evidence in the note is shortened to 100 characters', () => {
  const long = { ...assessment, criteria: assessment.criteria.map((c) => ({ ...c, evidence: c.evidence ? 'x'.repeat(300) : '' })) };
  const note = buildNote({ ...base, assessment: long, result: computeScore(scorecard, long) });
  const line = note.split('\n').find((l) => l.startsWith('✔ B2B'));
  assert.equal(line, `✔ B2B-Neukundenvertrieb >= 3 Jahre (MUST, x3): erfüllt – "${'x'.repeat(99)}…"`);
});

test('note stays within JOIN\'s 2,500 characters even in the worst case', () => {
  const big = require('../scorecards/sales-manager-digital-health.json'); // 13 criteria + flag
  const worst = {
    summary: 'z'.repeat(600),
    criteria: big.criteria.map((c) => ({ id: c.id, rating: 'partial', evidence: 'y'.repeat(300) })),
    flags: big.flags.map((f) => ({ id: f.id, raised: true, evidence: 'w'.repeat(300) })),
  };
  const flags = big.flags.map((f) => ({ ...f, evidence: 'w'.repeat(300), neverReject: true }));
  const note = buildNote({ ...base, scorecard: big, assessment: worst, result: computeScore(big, worst), flags });
  assert.ok(note.length <= NOTE_MAX_LENGTH, `note has ${note.length} characters`);
  assert.ok(note.endsWith('Die Entscheidung trifft ein Mensch.'));
  assert.match(note, /Stelle: Sales Manager Digital Health \(m\/w\/d\)/);
  // all criteria are still listed
  for (const c of big.criteria) assert.ok(note.includes(c.title), c.title);
});

test('manual review note on re-assessment says "Neubewertung"', () => {
  const n = buildManualReviewNote({ scorecard, reason: 'no_text', promptVersion: 'screening-v2', model: 'm', date: new Date('2026-12-11T10:00:00Z'), reassessment: true });
  assert.match(n, /^KI-Vorabeinschätzung – Neubewertung \(screening-v2, m, 11\.12\.2026\)/);
});
