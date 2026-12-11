// Node "Claude-Testmodus" (CLAUDE_MODE=mock): fake answer instead of calling Claude. Nothing leaves n8n.
// @include src/mock.js
const userMessage = $json.request.messages[0].content;
const cvText = (userMessage.match(/<cv>\n([\s\S]*?)\n<\/cv>/) || [null, ''])[1];
return { json: mockClaudeResponse($json.request, $('Einzeln verarbeiten').item.json.scorecard, cvText) };
