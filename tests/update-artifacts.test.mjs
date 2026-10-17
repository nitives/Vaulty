import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { stringify } from 'yaml';

test('release verification rejects missing, corrupt, wrong-version and missing-architecture updates', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vaulty-update-artifacts-'));
  const version = '1.0.5';
  const script = path.resolve('.github/verify-update-artifacts.mjs');
  const verify = () => execFileSync(process.execPath, [script, directory], { env: { ...process.env, RELEASE_TAG: `v${version}` }, stdio: 'pipe' });
  const data = Buffer.from('test installer bytes');
  const entry = (url) => ({ url, size: data.length, sha512: createHash('sha512').update(data).digest('base64') });
  const windows = { version, files: [entry('Vaulty-1.0.5.exe')] };
  const mac = { version, files: [entry('Vaulty-1.0.5-x64.zip'), entry('Vaulty-1.0.5-arm64.zip')] };
  const save = (name, manifest) => writeFile(path.join(directory, name), stringify(manifest));
  try {
    for (const file of [...windows.files, ...mac.files]) await writeFile(path.join(directory, file.url), data);
    await save('latest.yml', windows); await save('latest-mac.yml', mac);
    assert.match(verify().toString(), /matching versions/);
    await writeFile(path.join(directory, windows.files[0].url), Buffer.alloc(data.length, 0));
    assert.throws(verify, /checksum mismatch/);
    await writeFile(path.join(directory, windows.files[0].url), data);
    await save('latest.yml', { ...windows, version: '9.9.9' });
    assert.throws(verify, /version does not match/);
    await save('latest.yml', windows);
    await save('latest-mac.yml', { ...mac, files: mac.files.slice(0, 1) });
    assert.throws(verify, /both architecture ZIP/);
    await save('latest-mac.yml', mac);
    await rm(path.join(directory, mac.files[0].url));
    assert.throws(verify, /ENOENT/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
