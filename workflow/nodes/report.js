// Node "Prüfbericht bauen": after a run with at least one processed application, one HTML review report per
// allowed job (all results from the processing log incl. the evidence quotes, which are no longer in the JOIN note).
// Saved by the next node to /files/reports (= data/reports on this PC). No names, no contact data.
// @include src/report.js
const summary = $('Lauf-Zusammenfassung').first().json;
if (!Number(summary.processed)) return [];
const rows = $input.all().map((i) => i.json).filter((r) => r && r.applicationId != null);
const template = String($env.JOIN_APP_URL_TEMPLATE || '').trim();
const out = [];
for (const it of $('Konfiguration').all()) {
  const { jobId, scorecard } = it.json;
  const fileName = `pruefbericht-${jobId}.html`;
  const buf = Buffer.from(renderReport({ jobId, scorecard, rows, template }), 'utf8');
  const binary = this.helpers.prepareBinaryData
    ? await this.helpers.prepareBinaryData(buf, fileName, 'text/html')
    : { data: buf.toString('base64'), mimeType: 'text/html', fileName, fileExtension: 'html' };
  out.push({ json: { jobId, fileName }, binary: { data: binary } });
}
return out;
