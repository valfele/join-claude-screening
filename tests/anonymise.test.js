const test = require('node:test');
const assert = require('node:assert/strict');
const { anonymise, nameVariants } = require('../src/anonymise');
const { loadFixtures } = require('./helpers');

const fixtures = loadFixtures();

const lower = (s) => s.toLocaleLowerCase('de-DE');

// Phone digits may appear with any separators -> build a tolerant regex from the last 7 digits.
function phoneRegex(phone) {
  const digits = phone.replace(/\D/g, '').slice(-7);
  return new RegExp(digits.split('').join('[\\s./()-]*'));
}

test('there are 10 fictional CV fixtures (DE + EN, fit/borderline/misfit)', () => {
  assert.equal(fixtures.length, 10);
  const langs = new Set(fixtures.map((f) => f.meta.lang));
  assert.deepEqual([...langs].sort(), ['de', 'en']);
  const fits = fixtures.map((f) => f.meta.fit);
  assert.equal(fits.filter((f) => f === 'fit').length, 4);
  assert.equal(fits.filter((f) => f === 'borderline').length, 3);
  assert.equal(fits.filter((f) => f === 'misfit').length, 3);
});

for (const { meta, text } of fixtures) {
  test(`fixture ${meta.file}: no personal identifiers survive, city + experience stay`, () => {
    const out = anonymise(text, meta).text;
    const outLower = lower(out);

    // names incl. variants (umlauts, accents, apostrophes)
    for (const v of nameVariants([meta.firstName, meta.lastName])) {
      assert.ok(!outLower.includes(lower(v)), `name variant "${v}" survived`);
    }
    // email
    assert.ok(!outLower.includes(lower(meta.email)), 'known email survived');
    assert.doesNotMatch(out, /@/, 'an email address survived');
    // phone
    assert.doesNotMatch(out, phoneRegex(meta.phone), 'known phone survived');
    // URLs
    assert.doesNotMatch(out, /https?:\/\/|www\.|linkedin\.|xing\.|github\./i, 'a URL survived');
    // fixture-specific: street, postcode, DOB, birthplace, protected attributes, ...
    for (const s of meta.mustRemove) {
      assert.ok(!outLower.includes(lower(s)), `"${s}" survived`);
    }
    // what the scorecard needs: city of residence, employers, titles
    for (const s of meta.mustKeep) {
      assert.ok(out.includes(s), `"${s}" was removed but must stay`);
    }
    assert.ok(out.includes(meta.city), `city "${meta.city}" must stay`);
  });
}

test('address: street, house number and postcode removed, city kept', () => {
  const cases = [
    ['Musterstraße 12, 70173 Stuttgart', '[ADDRESS] Stuttgart'],
    ['Am Rheinufer 7a, 50668 Köln', '[ADDRESS] Köln'],
    ['Berger Straße 210, 60385 Frankfurt am Main', '[ADDRESS] Frankfurt am Main'],
    ['Karl-Liebknecht-Str. 103 · 04275 Leipzig', '[ADDRESS] Leipzig'],
    ['Hauptstr. 5-7, D-20095 Hamburg', '[ADDRESS] Hamburg'],
    ['Wohnort: Hamburg', 'Wohnort: Hamburg'],
    ['Pirckheimerstraße 5\n90408 Nürnberg', '[ADDRESS] Nürnberg'],
    ['14 Kingsway Road, London WC2B 6XF', '[ADDRESS], London [ADDRESS]'],
  ];
  for (const [input, expected] of cases) assert.equal(anonymise(input).text, expected, input);
});

test('address: amounts and years are not mistaken for postcodes or streets', () => {
  const s = 'Umsatz von 50000 Euro, 2015 – 2019 Software Engineering 2014, Quote 2023: 141 %';
  assert.equal(anonymise(s).text, s);
});

test('phone: German and international formats', () => {
  const phones = [
    '+49 30 23125 101',
    '+49 (0)40 66969 333',
    '+49 (0) 69 90009-312',
    '0049 69 90009 111',
    '(0221) 4710-123',
    '089 / 99998-214',
    '030.23125.678',
    '0171/1234567',
    '+44 20 7946 0123',
    '020 7946 0871',
  ];
  for (const p of phones) assert.equal(anonymise(`Tel: ${p}`).text, 'Tel: [PHONE]', p);
});

test('phone: dates and year ranges stay', () => {
  const s = '04/2022 – heute, 01.03.2019 - 12.2020, 2012 – 2016, 09/2016';
  assert.equal(anonymise(s).text, s);
});

test('date of birth, place of birth and age', () => {
  const cases = [
    ['Geburtsdatum: 14.07.1988 in Bremen', 'Geburtsdatum: [DOB]'],
    ['geb. 5. März 1990', 'geb. [DOB]'],
    ['geboren am 01.02.1985 in Frankfurt am Main', 'geboren am [DOB]'],
    ['Date of birth: 3 March 1995', 'Date of birth: [DOB]'],
    ['Born: 22/09/1979', 'Born: [DOB]'],
    ['born on March 3, 1995 in Leeds', 'born on [DOB]'],
    ['DOB: 1990-03-12', 'DOB: [DOB]'],
    ['Geburtsort: Görlitz, Sachsen', 'Geburtsort: [DOB], Sachsen'],
    ['Alter: 31', 'Alter: [AGE]'],
    ['Age: 47', 'Age: [AGE]'],
    ['34 Jahre alt, sportlich', '[AGE], sportlich'],
    ['aged 29', 'aged [AGE]'],
  ];
  for (const [input, expected] of cases) assert.equal(anonymise(input).text, expected, input);
});

test('experience durations are not treated as age', () => {
  const s = 'Seit über 6 Jahren im Vertrieb, 8 Jahre Erfahrung, eight years of sales';
  assert.equal(anonymise(s).text, s);
});

test('lines with marital status, nationality, religion, gender are removed', () => {
  const input = [
    'Familienstand: verheiratet, 2 Kinder',
    'Staatsangehörigkeit: deutsch',
    'Nationality: French',
    'Konfession: evangelisch',
    'Religion: none',
    'Gender: female',
    'Marital status: single',
    'Berufserfahrung',
  ].join('\n');
  assert.equal(anonymise(input).text, 'Berufserfahrung');
});

test('language skills and "international" stay', () => {
  const s = 'French (native), Deutsch (C1), International Business';
  assert.equal(anonymise(s).text, s);
});

test('names: case, umlaut transliteration, accents, initials, apostrophes', () => {
  const known = { firstName: 'Jörg', lastName: 'Schäfer' };
  assert.equal(anonymise('JÖRG SCHÄFER', known).text, '[NAME]');
  assert.equal(anonymise('Joerg Schaefer', known).text, '[NAME]');
  assert.equal(anonymise('Jorg Schafer', known).text, '[NAME]');
  assert.equal(anonymise('Köln, 02.11.2026  J. Schäfer', known).text, 'Köln, 02.11.2026  [NAME]');
  assert.equal(anonymise('Ansprechpartner: Herr Schäfer', known).text, 'Ansprechpartner: Herr [NAME]');

  const irish = { firstName: 'Daniel', lastName: "O'Rourke" };
  assert.equal(anonymise('Daniel O’Rourke', irish).text, '[NAME]');
  assert.equal(anonymise('daniel orourke', irish).text, '[NAME]');

  const accent = { firstName: 'Zoé', lastName: 'Lefèvre' };
  assert.equal(anonymise('Zoe Lefevre', accent).text, '[NAME]');
});

test('names: double-barrelled surname parts are removed individually', () => {
  const known = { firstName: 'Miriam', lastName: 'Özdemir-Kraus' };
  assert.equal(anonymise('Frau Kraus und Frau Özdemir', known).text, 'Frau [NAME] und Frau [NAME]');
});

test('names: words that merely contain the name stay', () => {
  const known = { firstName: 'Mark', lastName: 'Berg' };
  assert.equal(anonymise('Marktanalyse in Nürnberg, Mark Berg', known).text, 'Marktanalyse in Nürnberg, [NAME]');
});

test('emails and URLs', () => {
  assert.equal(anonymise('Mail: a.b-c@firma.example.de.').text, 'Mail: [EMAIL].');
  assert.equal(anonymise('https://www.linkedin.com/in/x-y.').text, '[URL].');
  assert.equal(anonymise('linkedin.com/in/someone | github.com/abc').text, '[URL] | [URL]');
  assert.equal(anonymise('Portfolio: meinname.de/portfolio').text, 'Portfolio: [URL]');
});

test('returns counts per type and handles empty input', () => {
  const r = anonymise('Tel: 0171/1234567, mail: x@example.com', {});
  assert.equal(r.counts.phone, 1);
  assert.equal(r.counts.email, 1);
  assert.deepEqual(anonymise('', {}), { text: '', counts: {} });
  assert.deepEqual(anonymise(undefined), { text: '', counts: {} });
});
