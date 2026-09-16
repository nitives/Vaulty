const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeJsonFile } = require('../apps/desktop/dist/lib/json-file.js');

test('atomic JSON replacement preserves old data on serialization failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulty-json-'));
  try {
    const file = path.join(dir, 'items.json');
    writeJsonFile(file, [{id: 'original'}]);
    assert.throws(() => writeJsonFile(file, {invalid: 1n}));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{id: 'original'}]);
    assert.deepEqual(fs.readdirSync(dir), ['items.json']);
    writeJsonFile(file, [{id: 'updated'}]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{id: 'updated'}]);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('write failures propagate instead of reporting success', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulty-json-'));
  try { assert.throws(() => writeJsonFile(path.join(dir, 'missing', 'items.json'), [])); }
  finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
