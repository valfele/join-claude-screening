// Generates the fictional test CVs as real files (PDF / DOCX) from tests/fixtures/cvs/*.txt.
// No dependencies: minimal PDF and DOCX writers below.
// Output: tests/fixtures/files/  -> used in phase 4 to apply to the JOIN test job.
// Usage: npm run fixtures
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadFixtures } = require('../tests/helpers.js');

const OUT = path.join(import.meta.dirname, '..', 'tests', 'fixtures', 'files');
fs.mkdirSync(OUT, { recursive: true });

// ---------- PDF ----------

// Windows-1252 bytes for characters outside Latin-1 (Helvetica WinAnsiEncoding).
const CP1252 = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97 };

function pdfString(s) {
  const bytes = [];
  for (const ch of s) {
    let b = CP1252[ch] ?? ch.codePointAt(0);
    if (b > 0xff) b = 0x3f; // '?'
    if (b === 0x28 || b === 0x29 || b === 0x5c) bytes.push(0x5c); // escape ( ) \
    bytes.push(b);
  }
  return Buffer.from(bytes);
}

function wrap(line, max = 100) {
  if (line.length <= max) return [line];
  const out = [];
  let rest = line;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    if (cut < 20) cut = max;
    out.push(rest.slice(0, cut));
    rest = '    ' + rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out;
}

// Simple RGB image (W x H), returned as raw bytes.
function image(w, h, pixel) {
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) buf.set(pixel(x, y), (y * w + x) * 3);
  return buf;
}

/**
 * @param {string[]} lines text lines (empty array = no text layer)
 * @param {object} opts { photo: boolean, scanned: boolean }
 */
function makePdf(lines, { photo = false, scanned = false } = {}) {
  const W = 595, H = 842, LEAD = 12, TOP = 800, BOTTOM = 50;
  const wrapped = lines.flatMap((l) => wrap(l));
  const perPage = Math.floor((TOP - BOTTOM) / LEAD);
  const pages = [];
  for (let i = 0; i < Math.max(wrapped.length, 1); i += perPage) pages.push(wrapped.slice(i, i + perPage));

  const objects = []; // index = object number - 1
  const add = (buf) => objects.push(buf) ;
  const ref = () => objects.length; // number of the last added object

  add(null); // 1: catalog (filled later)
  add(null); // 2: pages (filled later)
  add(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  const font = ref();

  let imgRef = null;
  let imgW = 0, imgH = 0;
  if (photo || scanned) {
    if (photo) {
      [imgW, imgH] = [90, 110];
      var raw = image(imgW, imgH, (x, y) => {
        const dx = x - 45, dy = y - 40;
        if (dx * dx + dy * dy < 22 * 22) return [205, 170, 140]; // "head"
        if (y > 70 && Math.abs(dx) < 40 - (110 - y) / 3) return [60, 80, 120]; // "shoulders"
        return [225, 230, 235];
      });
    } else {
      // "scan": grey paper with dark bars where text lines would be, no text layer
      [imgW, imgH] = [595, 842];
      var raw = image(imgW, imgH, (x, y) => {
        const noise = (x * 7 + y * 13) % 11;
        const lineNo = Math.floor((y - 60) / 14);
        const inLine = y > 60 && (y - 60) % 14 < 7 && lineNo < 45;
        const len = 120 + ((lineNo * 97) % 380);
        const v = inLine && x > 50 && x < 50 + len ? 40 + noise : 238 - noise;
        return [v, v, v];
      });
    }
    const data = zlib.deflateSync(raw);
    add(Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`),
      data,
      Buffer.from('\nendstream'),
    ]));
    imgRef = ref();
  }

  const pageRefs = [];
  pages.forEach((pageLines, p) => {
    const parts = [];
    if (scanned && p === 0) parts.push(Buffer.from(`q ${W} 0 0 ${H} 0 0 cm /Im1 Do Q\n`));
    if (photo && p === 0) parts.push(Buffer.from(`q ${imgW} 0 0 ${imgH} ${W - 50 - imgW} ${H - 40 - imgH} cm /Im1 Do Q\n`));
    if (!scanned) {
      parts.push(Buffer.from(`BT /F1 9 Tf ${LEAD} TL 50 ${TOP} Td\n`));
      for (const l of pageLines) parts.push(Buffer.from('('), pdfString(l), Buffer.from(") '\n"));
      parts.push(Buffer.from('ET\n'));
    }
    const content = Buffer.concat(parts);
    add(Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('endstream')]));
    const contentRef = ref();
    const xobj = imgRef && p === 0 ? ` /XObject << /Im1 ${imgRef} 0 R >>` : '';
    add(Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${font} 0 R >>${xobj} >> /Contents ${contentRef} 0 R >>`,
    ));
    pageRefs.push(ref());
  });

  objects[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>');
  objects[1] = Buffer.from(`<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`);

  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets = [];
  objects.forEach((obj, i) => {
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), obj, Buffer.from('\nendobj\n')]);
    offsets.push(offset);
    offset += b.length;
    chunks.push(b);
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref));
  return Buffer.concat(chunks);
}

// ---------- DOCX ----------

function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8');
    const deflated = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const nameBuf = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // version
    header.writeUInt16LE(0x0800, 6); // UTF-8 names
    header.writeUInt16LE(8, 8); // deflate
    header.writeUInt32LE(0, 10); // time/date
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(deflated.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);
    local.push(header, nameBuf, deflated);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(0, 12);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(deflated.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += header.length + nameBuf.length + deflated.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBuf, end]);
}

const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function makeDocx(lines) {
  const paragraphs = lines
    .map((l) => (l ? `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(l)}</w:t></w:r></w:p>` : '<w:p/>'))
    .join('');
  return zip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
    'word/document.xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      paragraphs +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>' +
      '</w:body></w:document>',
  });
}

// ---------- main ----------

for (const { meta, text } of loadFixtures()) {
  const base = meta.file.replace(/\.txt$/, '');
  const lines = text.replace(/\s+$/, '').split('\n');
  let file, buf;
  switch (meta.format) {
    case 'pdf': [file, buf] = [`${base}.pdf`, makePdf(lines)]; break;
    case 'pdf-photo': [file, buf] = [`${base}.pdf`, makePdf(lines, { photo: true })]; break;
    case 'scanned-pdf': [file, buf] = [`${base}.pdf`, makePdf([], { scanned: true })]; break;
    case 'docx': [file, buf] = [`${base}.docx`, makeDocx(lines)]; break;
    default: throw new Error(`unknown format ${meta.format} in ${meta.file}`);
  }
  fs.writeFileSync(path.join(OUT, file), buf);
  console.log(`${file.padEnd(36)} ${String(buf.length).padStart(7)} bytes`);
}
