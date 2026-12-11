// Every scorecard in scorecards/ must be structurally valid and named after its jobSlug.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateScorecard } = require('../src/score');

const DIR = path.join(__dirname, '..', 'scorecards');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'));

test('scorecards folder is not empty', () => {
  assert.ok(files.length > 0);
});

for (const file of files) {
  test(`scorecard ${file} is valid`, () => {
    const sc = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
    assert.deepEqual(validateScorecard(sc), []);
    if (sc.jobSlug) assert.equal(file, `${sc.jobSlug}.json`, 'file name must match jobSlug');
  });
}

test('job ids are unique across scorecards (placeholders excepted)', () => {
  const ids = files
    .map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).jobId)
    .filter((id) => !/^TODO|^TEST/.test(id));
  assert.equal(new Set(ids).size, ids.length);
});
