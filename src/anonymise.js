// Anonymisation of CV text and screening answers before anything is sent to Claude.
// Spec: docs/spec.md -> "Anonymisation". Deterministic rules, no LLM.
// Pure function, no imports: this file is copied 1:1 into an n8n Code node.
//
// Removed / replaced:            Placeholder
//   names known from JOIN        [NAME]
//   email addresses              [EMAIL]
//   URLs                         [URL]
//   phone numbers                [PHONE]
//   street + house no., postcode [ADDRESS]   (city/region of residence is KEPT)
//   date + place of birth        [DOB]
//   age                          [AGE]
//   lines with marital status, nationality, religion, gender -> line removed

const SEP = '[ \\t]*[./-]?[ \\t]*'; // separator inside phone numbers (never a line break)

const PROTECTED_LINE = new RegExp(
  [
    'familienstand',
    'marital status',
    'staatsangeh',
    'nationalit[äa]t',
    'nationality',
    'citizenship',
    'konfession',
    'glaubensbekenntnis',
    '(?<![\\p{L}])religion\\s*:',
    '(?<![\\p{L}])geschlecht\\s*:',
    '(?<![\\p{L}])gender\\s*:',
    '(?<![\\p{L}])(?:verheiratet|ledig|geschieden|verwitwet)(?![\\p{L}])',
  ].join('|'),
  'iu',
);

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;

const URL_PATTERNS = [
  // explicit scheme or www.
  /(?:https?:\/\/|www\.)[^\s|·•,;()<>"]+/giu,
  // profile sites without scheme
  /(?<![\p{L}\p{N}.@-])(?:[a-z0-9-]+\.)*(?:linkedin|xing|github|gitlab|bitbucket|behance|dribbble|twitter|instagram|facebook|medium|stackoverflow)\.(?:com|de|io|org|net)(?:\/[^\s|·•,;()<>"]*)?/giu,
  // any domain followed by a path
  /(?<![\p{L}\p{N}.@-])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,6}\/[^\s|·•,;()<>"]+/giu,
];

const MONTHS =
  '(?:Jan|Feb|Mär|Mar|Apr|Mai|May|Jun|Jul|Aug|Sep|Okt|Oct|Nov|Dez|Dec)\\p{L}*\\.?';
const DATE = [
  '\\d{4}-\\d{2}-\\d{2}',
  '\\d{1,2}\\.\\s?\\d{1,2}\\.\\s?\\d{2,4}',
  '\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}',
  `\\d{1,2}\\.?\\s+${MONTHS}\\s+\\d{4}`,
  `${MONTHS}\\s+\\d{1,2},?\\s+\\d{4}`,
  '\\d{4}',
].join('|');
const PLACE = '[\\p{Lu}][\\p{L}-]*(?:\\s+(?:am|an der|im|ob der|upon)\\s+[\\p{Lu}][\\p{L}-]*)?';
const DOB = new RegExp(
  `((?<![\\p{L}])(?:geb\\.|geboren(?:\\s+am)?|geburtsdatum|geburtstag|date of birth|birth date|birthdate|dob|born(?:\\s+on)?)\\s*:?\\s*)` +
    `(?:${DATE})(?:,?\\s+(?:in|at)\\s+${PLACE})?`,
  'giu',
);
const BIRTHPLACE = /((?<![\p{L}])(?:geburtsort|place of birth|birthplace)\s*:?\s*)[^,;|·•\n]+/giu;

const AGE = [
  /((?<![\p{L}])(?:alter|age|aged)\s*:?\s*)\d{1,2}(?!\d)(?:\s*(?:jahre|years))?/giu,
  /(?<![\p{N}])\d{1,2}\s*(?:jahre alt|years old|years of age)(?![\p{L}])/giu,
  /(?<![\p{N}])\d{1,2}-?jährige?[rn]?(?![\p{L}])/giu,
];

const PHONE_INTL = new RegExp(
  `(?<![\\p{L}\\p{N}+])(?:\\+|00)\\d{1,3}(?:${SEP}\\(0\\))?(?:${SEP}\\(?\\d{1,6}\\)?)+`,
  'gu',
);
const PHONE_NATIONAL = new RegExp(
  `(?<![\\p{L}\\p{N}+])\\(?0\\d{2,5}\\)?(?:${SEP}\\d{2,})+`,
  'gu',
);

// First letter in either case: "Musterstraße" and "Karl-Liebknecht-Str."
const STREET_SUFFIX =
  '(?:[Ss]traße|[Ss]trasse|[Ss]tr\\.|[Ww]eg|[Aa]llee|[Pp]latz|[Gg]asse|[Rr]ing|[Dd]amm|[Uu]fer|[Cc]haussee|[Ss]teig|[Pp]fad)';
const STREET_PREFIX = '(?:(?:Am|An der|An den|Auf der|Auf dem|Im|In der|In den|Zum|Zur|Unter den)\\s+)?';
const HOUSE_NO = '\\s*\\d{1,3}(?!\\d)\\s?[a-zA-Z]?(?![\\p{L}])(?:\\s*[-/]\\s*\\d{1,3}[a-zA-Z]?)?';
const STREET_DE = [
  // "Musterstraße 12", "Karl-Liebknecht-Str. 103", "Am Rheinufer 7a"
  new RegExp(`${STREET_PREFIX}[\\p{Lu}][\\p{L}.-]*?${STREET_SUFFIX}${HOUSE_NO}`, 'gu'),
  // "Berger Straße 210", "Königsbrücker Straße 40"
  new RegExp(
    `${STREET_PREFIX}[\\p{Lu}][\\p{L}-]*\\s+(?:Straße|Strasse|Str\\.|Weg|Allee|Platz|Gasse|Ring|Damm|Ufer|Chaussee)${HOUSE_NO}`,
    'gu',
  ),
];
const STREET_EN =
  /(?<![\p{L}\p{N}])\d{1,4}[A-Za-z]?,?\s+(?:[\p{Lu}][\p{L}'-]*\s+){1,3}(?:Street|St\.|Road|Rd\.|Avenue|Ave\.|Lane|Drive|Way|Close|Place|Square|Crescent|Terrace|Gardens|Court|Grove|Mews|Row|Walk)(?![\p{L}])/gu;
// German postcode: 5 digits followed by a city name, only at line start, after a
// separator or after a street placeholder (avoids hitting amounts like "50000 Euro").
const POSTCODE_DE = /(?<=^|[,|·•;:]\s*|\[ADDRESS\]\s*)(?:D-)?\d{5}(?=\s+\p{Lu})/gmu;
const POSTCODE_UK = /(?<![\p{L}\p{N}])[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}(?![\p{L}\p{N}])/gu;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function transliterate(s) {
  return s
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss');
}

function stripDiacritics(s) {
  return s.normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');
}

// All spellings of the known names we want to catch.
function nameVariants(names) {
  const tokens = new Set();
  const add = (t) => {
    t = (t || '').trim();
    if (t.length < 2) return;
    for (const v of [t, transliterate(t), stripDiacritics(t)]) {
      tokens.add(v);
      if (/['’]/.test(v)) {
        tokens.add(v.replace(/['’]/g, ''));
        tokens.add(v.replace(/'/g, '’'));
        tokens.add(v.replace(/’/g, "'"));
      }
    }
  };
  for (const name of names) {
    if (!name) continue;
    add(name);
    for (const part of name.split(/[\s'’-]+/)) if (part.length >= 3) add(part);
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

function countingReplace(text, regex, replacement, counts, key) {
  return text.replace(regex, (...args) => {
    counts[key] = (counts[key] || 0) + 1;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
}

/**
 * @param {string} text  CV text or a screening answer
 * @param {object} known identifiers known from JOIN: { firstName, lastName, email, phone }
 * @returns {{ text: string, counts: object }} anonymised text + number of replacements per type
 */
function anonymise(text, known = {}) {
  const counts = {};
  let t = String(text || '').replace(/\r\n?/g, '\n');

  // 1. Lines with protected attributes are removed completely.
  t = t
    .split('\n')
    .filter((line) => {
      if (PROTECTED_LINE.test(line)) {
        counts.removedLines = (counts.removedLines || 0) + 1;
        return false;
      }
      return true;
    })
    .join('\n');

  // 2. Emails (before URLs: they contain domains). Known email first, exact.
  if (known.email) t = countingReplace(t, new RegExp(escapeRegExp(known.email), 'giu'), '[EMAIL]', counts, 'email');
  t = countingReplace(t, EMAIL, '[EMAIL]', counts, 'email');

  // 3. URLs (keep a trailing full stop out of the URL).
  for (const re of URL_PATTERNS) {
    t = countingReplace(t, re, (m) => (m.endsWith('.') ? '[URL].' : '[URL]'), counts, 'url');
  }

  // 4. Date/place of birth and age (before phones, dates look like numbers).
  t = countingReplace(t, DOB, (m, label) => `${label}[DOB]`, counts, 'dob');
  t = countingReplace(t, BIRTHPLACE, (m, label) => `${label}[DOB]`, counts, 'dob');
  t = countingReplace(t, AGE[0], (m, label) => `${label}[AGE]`, counts, 'age');
  t = countingReplace(t, AGE[1], '[AGE]', counts, 'age');
  t = countingReplace(t, AGE[2], '[AGE]', counts, 'age');

  // 5. Phone numbers: 7-15 digits, international or German national format.
  const phone = (m) => {
    const digits = m.replace(/\D/g, '').length;
    if (digits < 7 || digits > 15) return m;
    counts.phone = (counts.phone || 0) + 1;
    return '[PHONE]';
  };
  t = t.replace(PHONE_INTL, phone).replace(PHONE_NATIONAL, phone);

  // 6. Street + house number and postcode -> [ADDRESS]; the city name stays.
  for (const re of STREET_DE) t = countingReplace(t, re, '[ADDRESS]', counts, 'address');
  t = countingReplace(t, STREET_EN, '[ADDRESS]', counts, 'address');
  t = countingReplace(t, POSTCODE_DE, '[ADDRESS]', counts, 'address');
  t = countingReplace(t, POSTCODE_UK, '[ADDRESS]', counts, 'address');
  t = t.replace(/\[ADDRESS\](?:[ \t,|·•]*\n?[ \t]*\[ADDRESS\])+/g, '[ADDRESS]');

  // 7. Names known from JOIN incl. variants (umlauts, accents, apostrophes, initials).
  const variants = nameVariants([
    known.firstName,
    known.lastName,
    known.firstName && known.lastName ? `${known.firstName} ${known.lastName}` : '',
  ]);
  if (variants.length) {
    const nameRe = new RegExp(
      `(?<![\\p{L}\\p{N}])(?:${variants.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`,
      'giu',
    );
    t = countingReplace(t, nameRe, '[NAME]', counts, 'name');
    t = t.replace(/(?<![\p{L}])\p{Lu}\.\s*\[NAME\]/gu, '[NAME]'); // "J. [NAME]"
    t = t.replace(/\[NAME\](?:[ \t-]+\[NAME\])+/g, '[NAME]');
  }

  return { text: t, counts };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { anonymise, nameVariants };
}
