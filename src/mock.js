// Test mode (CLAUDE_MODE=mock): a fake Claude response so the whole workflow can run without an
// Anthropic API key. Nothing leaves n8n. Results are clearly marked and are never written to JOIN.
// The rating is a crude keyword match against the anonymised CV – NOT a real assessment.
// Pure functions, no imports: copied 1:1 into an n8n Code node.

const MOCK_MODEL = 'testmodus-ohne-ki';
const MOCK_SUMMARY = 'TESTMODUS: Diese Einschätzung stammt nicht von Claude, sondern aus einem einfachen Stichwortabgleich.';

function keywords(criterion) {
  const text = `${criterion.title || ''} ${criterion.description || ''}`.toLowerCase();
  const stop = new Set(['erfahrung', 'experience', 'mindestens', 'jahre', 'years', 'sowie', 'oder', 'ideally', 'bereich', 'kenntnisse']);
  return [...new Set(text.match(/[\p{L}]{5,}/gu) || [])].filter((w) => !stop.has(w));
}

/** Fake tool input in the shape of submit_assessment. */
function mockAssessment(scorecard, cvText) {
  const lines = String(cvText || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const lower = lines.map((l) => l.toLowerCase());
  const criteria = scorecard.criteria.map((c) => {
    const words = keywords(c);
    const hits = words.filter((w) => lower.some((l) => l.includes(w)));
    const line = hits.length ? lines[lower.findIndex((l) => l.includes(hits[0]))] : '';
    let rating = 'not_assessable';
    if (c.type === 'EXCLUDE') rating = 'not_met';
    else if (hits.length >= 2) rating = 'met';
    else if (hits.length === 1) rating = 'partial';
    return { id: c.id, rating, evidence: c.type === 'EXCLUDE' ? '' : line.slice(0, 120) };
  });
  const out = { criteria, summary: MOCK_SUMMARY };
  if (Array.isArray(scorecard.flags) && scorecard.flags.length) {
    out.flags = scorecard.flags.map((f) => ({ id: f.id, raised: false, evidence: '' }));
  }
  return out;
}

/** Fake Messages API response (same shape as the real one, so the same parser is used). */
function mockClaudeResponse(request, scorecard, cvText) {
  const promptChars = JSON.stringify(request).length;
  return {
    model: MOCK_MODEL,
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 'mock', name: 'submit_assessment', input: mockAssessment(scorecard, cvText) }],
    // rough estimate (~4 characters per token) so the cost report has numbers to show
    usage: { input_tokens: Math.round(promptChars / 4), output_tokens: 0 },
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { mockAssessment, mockClaudeResponse, MOCK_MODEL, MOCK_SUMMARY };
}
