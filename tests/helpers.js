// Loads the fictional CV fixtures (tests/fixtures/cvs/*.txt).
// File format: a header between "---" lines (key: value, lists separated by " | "), then the CV text.
const fs = require('node:fs');
const path = require('node:path');

const CV_DIR = path.join(__dirname, 'fixtures', 'cvs');

function parseFixture(file) {
  const raw = fs.readFileSync(path.join(CV_DIR, file), 'utf8').replace(/\r\n?/g, '\n');
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error(`Bad fixture header: ${file}`);
  const meta = { file, id: file.slice(0, 2) };
  for (const line of match[1].split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const i = line.indexOf(':');
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim();
    meta[key] = key === 'mustRemove' || key === 'mustKeep' ? value.split(' | ').map((s) => s.trim()) : value;
  }
  return { meta, text: match[2] };
}

function loadFixtures() {
  return fs
    .readdirSync(CV_DIR)
    .filter((f) => f.endsWith('.txt'))
    .sort()
    .map(parseFixture);
}

module.exports = { loadFixtures, CV_DIR };
