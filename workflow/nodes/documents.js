// Node "Dokumente laden": downloads CV and cover letter via their pre-signed URLs (no JOIN token is sent there).
// DOCX -> text right here; PDF -> binary for the next node ("PDF-Text auslesen"). One output item per document.
// @include src/docx.js
// @include src/prompt.js
const zlib = require('zlib');
const app = $input.first().json.data;
if ($('Einzeln verarbeiten').first().json.storedWrite) {
  return [{ json: { kind: 'cv', storedWrite: true }, pairedItem: { item: 0 } }]; // stored result: no download needed
}
const out = [];
for (const [kind, type] of [['cv', 'CV'], ['coverLetter', 'COVER_LETTER']]) {
  const doc = (app.documents || []).find((d) => d.type === type);
  if (!doc) {
    if (kind === 'cv') out.push({ json: { kind, missing: true } });
    continue;
  }
  const fk = fileKind(doc.name);
  const base = { kind, fileKind: fk };
  if (fk === 'other') {
    out.push({ json: { ...base, unsupported: true } });
    continue;
  }
  let buf;
  try {
    const res = await this.helpers.httpRequest({ method: 'GET', url: doc.url, encoding: 'arraybuffer', timeout: 60000 });
    buf = Buffer.from(res);
  } catch (e) {
    // no URL in the message: it contains a signature
    out.push({ json: { ...base, downloadError: `HTTP ${e.httpCode || e.statusCode || (e.response && e.response.status) || '?'}` } });
    continue;
  }
  if (fk === 'docx') {
    try {
      out.push({ json: { ...base, text: docxToText(buf, zlib) } });
    } catch (e) {
      out.push({ json: { ...base, text: '', extractError: String(e.message).slice(0, 120) } });
    }
    continue;
  }
  const fileName = `${kind}.pdf`;
  const binary = this.helpers.prepareBinaryData
    ? await this.helpers.prepareBinaryData(buf, fileName, 'application/pdf')
    : { data: buf.toString('base64'), mimeType: 'application/pdf', fileName, fileExtension: 'pdf' };
  out.push({ json: base, binary: { file: binary } });
}
return out.map((o) => ({ ...o, pairedItem: { item: 0 } }));
