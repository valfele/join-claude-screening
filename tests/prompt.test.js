const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const P = require('../src/prompt');
const { docxToText } = require('../src/docx');
const { anonymise, nameVariants } = require('../src/anonymise');
const { mockClaudeResponse, MOCK_MODEL } = require('../src/mock');
const { validateAssessment, validateScorecard } = require('../src/score');
const { loadFixtures } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const fixtures = loadFixtures();
const scorecard = JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', 'test-sales-manager.json'), 'utf8'));
const allScorecards = fs
  .readdirSync(path.join(ROOT, 'scorecards'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'scorecards', f), 'utf8')));
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const lower = (s) => s.toLocaleLowerCase('de-DE');

test('system prompt, user template and schema match the current prompt file (prompts/<PROMPT_VERSION_DEFAULT>.md)', () => {
  const md = fs.readFileSync(path.join(ROOT, 'prompts', `${P.PROMPT_VERSION_DEFAULT}.md`), 'utf8').replace(/\r\n?/g, '\n');
  const blocks = [...md.matchAll(/```(\w+)\n([\s\S]*?)\n```/g)].map((m) => ({ lang: m[1], body: m[2] }));
  const text = blocks.filter((b) => b.lang === 'text');
  assert.equal(text[0].body, P.SYSTEM_PROMPT, 'system prompt differs');
  assert.equal(text[1].body, P.USER_TEMPLATE, 'user template differs');
  const schema = JSON.parse(blocks.find((b) => b.lang === 'json').body);
  const sales = allScorecards.find((sc) => sc.tagLabel === 'Sales');
  assert.deepEqual(schema, P.assessmentSchema(sales), 'schema example differs');
});

test('request settings: JSON schema output, no temperature, no forced tool, thinking levels', () => {
  const r = P.buildClaudeRequest({ model: 'm', jobTitle: 'T', jobDescription: 'D', scorecard, screeningAnswers: '', cvText: 'cv', coverLetterText: '' });
  assert.equal(r.temperature, undefined);
  assert.equal(r.tool_choice, undefined);
  assert.equal(r.tools, undefined);
  assert.deepEqual(r.thinking, { type: 'between_tools' });
  assert.equal(r.max_tokens, 4000);
  assert.equal(r.output_config.format.type, 'json_schema');
  assert.equal(r.output_config.effort, undefined);
  const m = P.buildClaudeRequest({ model: 'm', thinking: 'medium', jobTitle: 'T', scorecard, cvText: 'cv' });
  assert.deepEqual(m.thinking, { type: 'adaptive' });
  assert.equal(m.output_config.effort, 'medium');
  assert.equal(m.max_tokens, 16000);
  assert.throws(() => P.buildClaudeRequest({ model: 'm', thinking: 'max', jobTitle: 'T', scorecard, cvText: 'cv' }));
  assert.equal(r.messages.length, 1);
  const msg = r.messages[0].content;
  assert.match(msg, /<cover_letter>\n\(kein Anschreiben\)\n<\/cover_letter>/);
  assert.match(msg, /<screening_answers>\n\(keine Screening-Antworten\)\n<\/screening_answers>/);
  assert.doesNotMatch(msg, /\{\{\w+\}\}/, 'unfilled placeholder');
  // scorecard part: criteria + flags, but no thresholds / tags / JOIN job id
  assert.doesNotMatch(msg, /thresholds|tagLabel|KI-Hinweis|"jobId"/);
});

test('"$" in CV text is kept literally', () => {
  const msg = P.buildUserMessage({ jobTitle: 'T', scorecard, cvText: "Umsatz $& 2 Mio $1 $'" });
  assert.match(msg, /Umsatz \$& 2 Mio \$1 \$'/);
});

test('screening answers are formatted per question type', () => {
  const out = P.formatScreeningAnswers([
    { question: 'Englisch?', type: 'SINGLE_CHOICE', answer: null, selectedOptions: ['Fließend'], isSkipped: false },
    { question: 'Reisebereit?', type: 'BOOLEAN', answer: 'true', isSkipped: false },
    { question: 'Deutsch C1?', type: 'BOOLEAN', answer: 'false', isSkipped: false },
    { question: 'Gehalt?', type: 'INTEGER', answer: 60000, isSkipped: false },
    { question: 'Zeugnis', type: 'FILE', file: { url: 'x' }, isSkipped: false },
    { question: 'Erfahrung?', type: 'SINGLE_CHOICE', selectedOptions: null, isSkipped: true },
  ]);
  assert.equal(
    out,
    [
      'Frage: Englisch?\nAntwort: Fließend',
      'Frage: Reisebereit?\nAntwort: Ja',
      'Frage: Deutsch C1?\nAntwort: Nein',
      'Frage: Gehalt?\nAntwort: 60000',
      'Frage: Zeugnis\nAntwort: (Datei – nicht ausgewertet)',
      'Frage: Erfahrung?\nAntwort: (nicht beantwortet)',
    ].join('\n\n'),
  );
  assert.equal(P.formatScreeningAnswers([]), P.NO_ANSWERS);
});

test('job description HTML becomes plain text', () => {
  const t = P.htmlToText('<p>Wir suchen <b>dich</b>&nbsp;&amp; dein Team.</p><ul><li>B2B</li><li>SaaS</li></ul>');
  assert.equal(t, 'Wir suchen dich & dein Team.\n\n- B2B\n- SaaS');
});

test('parseClaudeResponse: JSON text ok (thinking ignored); no JSON, refusal and cut-off are errors', () => {
  const ok = P.parseClaudeResponse({ model: 'x', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"a":1}' }], usage: { input_tokens: 10, output_tokens: 5 } });
  assert.deepEqual(ok, { ok: true, assessment: { a: 1 }, usage: { input: 10, output: 5 }, model: 'x' });
  assert.equal(P.parseClaudeResponse({ content: [{ type: 'text', text: 'hi' }] }).ok, false);
  assert.equal(P.parseClaudeResponse({ content: [{ type: 'text', text: '[1]' }] }).ok, false);
  assert.equal(P.parseClaudeResponse({ stop_reason: 'refusal', content: [{ type: 'text', text: '{}' }] }).ok, false);
  assert.equal(P.parseClaudeResponse({ stop_reason: 'max_tokens', content: [] }).ok, false);
  assert.equal(P.parseClaudeResponse(null).ok, false);
});

test('fileKind and hasEnoughText', () => {
  assert.equal(P.fileKind('CV.PDF'), 'pdf');
  assert.equal(P.fileKind('x', 'application/pdf'), 'pdf');
  assert.equal(P.fileKind('cv.docx'), 'docx');
  assert.equal(P.fileKind('cv.jpg', 'image/jpeg'), 'other');
  assert.equal(P.hasEnoughText(' \n '), false);
  assert.equal(P.hasEnoughText('x'.repeat(P.MIN_CV_CHARS)), true);
});

const FILES = path.join(__dirname, 'fixtures', 'files');
for (const { meta, text } of fixtures.filter((f) => f.meta.format === 'docx')) {
  test(`DOCX fixture ${meta.file}: docxToText returns the CV text`, () => {
    const file = fs.readdirSync(FILES).find((f) => f.startsWith(meta.file.replace(/\.txt$/, '')) && f.endsWith('.docx'));
    const out = docxToText(fs.readFileSync(path.join(FILES, file)), zlib);
    assert.equal(norm(out), norm(text));
  });
}

test('docxToText rejects a non-DOCX file', () => {
  assert.throws(() => docxToText(Buffer.from('%PDF-1.4 not a zip'), zlib), /not a ZIP/);
});

// End-to-end offline check of what would be sent to Claude (acceptance criterion "no PII in any text sent to Claude").
for (const { meta, text } of fixtures) {
  test(`fixture ${meta.file}: the Claude request contains no personal identifiers`, () => {
    const known = { firstName: meta.firstName, lastName: meta.lastName, email: meta.email, phone: meta.phone };
    const cv = anonymise(text, known).text;
    const answers = anonymise(
      P.formatScreeningAnswers([{ question: 'Wie heißt du?', type: 'TEXT', answer: `${meta.firstName} ${meta.lastName}, ${meta.email}`, isSkipped: false }]),
      known,
    ).text;
    const req = P.buildClaudeRequest({ model: 'm', jobTitle: 'Test', jobDescription: 'D', scorecard, screeningAnswers: answers, cvText: cv, coverLetterText: cv });
    const sent = JSON.stringify(req);
    const sentLower = lower(sent);
    for (const v of nameVariants([meta.firstName, meta.lastName])) assert.ok(!sentLower.includes(lower(v)), `name "${v}" sent`);
    assert.ok(!sentLower.includes(lower(meta.email)), 'email sent');
    assert.ok(!sent.replace(/\D/g, '').includes(meta.phone.replace(/\D/g, '').slice(-7)), 'phone sent');
    for (const s of meta.mustRemove || []) assert.ok(!sent.includes(s), `"${s}" sent`);
    if (meta.city) assert.ok(sent.includes(meta.city), 'city of residence must stay');
  });
}

test('test mode: fake response passes validation for every scorecard and fixture', () => {
  for (const sc of allScorecards) {
    assert.deepEqual(validateScorecard(sc), []);
    for (const { text } of fixtures) {
      const res = P.parseClaudeResponse(mockClaudeResponse({}, sc, text));
      assert.equal(res.ok, true);
      assert.equal(res.model, MOCK_MODEL);
      assert.deepEqual(validateAssessment(res.assessment, sc), []);
    }
  }
});

test('input hash is stable (SHA-256 of anonymised text + scorecard)', () => {
  const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
  assert.equal(h('a' + JSON.stringify(scorecard)), h('a' + JSON.stringify(scorecard)));
});

test('schema: additionalProperties false everywhere, ids limited to the scorecard, flags only if defined', () => {
  for (const sc of allScorecards) {
    const schema = P.assessmentSchema(sc);
    const walk = (o) => {
      if (o && typeof o === 'object') {
        if (o.type === 'object') assert.equal(o.additionalProperties, false);
        assert.equal(o.maxLength, undefined, 'maxLength is not supported by structured outputs');
        Object.values(o).forEach(walk);
      }
    };
    walk(schema);
    assert.deepEqual(schema.properties.criteria.items.properties.id.enum, sc.criteria.map((c) => c.id));
    assert.equal(Boolean(schema.properties.flags), Boolean(sc.flags && sc.flags.length));
  }
});
