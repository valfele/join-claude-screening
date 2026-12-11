// Plain text from a DOCX file (word/document.xml), without dependencies.
// Spec: docs/spec.md -> step 5 "Extract text" (DOCX via a converter or code node).
// Pure function: copied 1:1 into an n8n Code node. zlib is passed in (require('zlib') in n8n).

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXmlEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return XML_ENTITIES[e];
  });
}

/** Reads one file from a ZIP archive (central directory; stored or deflated). Returns a Buffer or null. */
function readZipEntry(buf, wanted, zlib) {
  // End of central directory record: signature 0x06054b50, search backwards (max. 64 KB comment)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a ZIP/DOCX file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt ZIP central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(start, start + compSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`unsupported ZIP compression method ${method}`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/**
 * @param {Buffer} buf DOCX file content
 * @param {object} zlib Node's zlib module
 * @returns {string} text with one line per paragraph; throws if the file is not a DOCX
 */
function docxToText(buf, zlib) {
  const xmlBuf = readZipEntry(buf, 'word/document.xml', zlib);
  if (!xmlBuf) throw new Error('word/document.xml not found (not a DOCX file)');
  const xml = xmlBuf.toString('utf8');
  const body = (xml.match(/<w:body[^>]*>([\s\S]*)<\/w:body>/) || [null, xml])[1];
  const text = body
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tc>/g, '\t') // table cells side by side
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(text)
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { docxToText, readZipEntry };
}
