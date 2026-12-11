// Teams message for error alerts (Teams "Workflows" webhook: post to a channel). Pure function,
// copied into the n8n Code nodes. Content: ids, step, technical message – no personal data.
function teamsPayload(title, lines) {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
            ...lines.map((l) => ({ type: 'TextBlock', text: l, wrap: true, spacing: 'Small' })),
          ],
        },
      },
    ],
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { teamsPayload };
