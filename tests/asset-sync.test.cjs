const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../apps/web/src/lib/sync.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const item = { imageUrl: 'images/example.png' };

function harness(options = {}) {
  const state = {
    session: { accessToken: 'test-token', user: { id: 'user-a' } },
    vaultPath: '/vault-a',
    files: new Map(),
    remote: new Map(),
    uploads: [],
    downloads: [],
    reads: [],
    clock: 0,
    uploadError: null,
    downloadError: null,
    uploadHook: null,
    ...options,
  };
  const persisted = options.persisted ?? new Map();
  const api = {
    getStoragePath: async () => state.vaultPath,
    vaultFileExists: async (relativePath) => {
      const file = state.files.get(relativePath);
      return { success: true, exists: Boolean(file), ...(file ? stats(file) : {}) };
    },
    readVaultFile: async (relativePath) => {
      state.reads.push(relativePath);
      const file = state.files.get(relativePath);
      return file
        ? { success: true, data: file.data, mimeType: 'image/png', ...stats(file) }
        : { success: false, error: 'Missing file' };
    },
    writeVaultFile: async (relativePath, data) => {
      putFile(relativePath, data);
      return { success: true, size: state.files.get(relativePath).size };
    },
  };
  function stats(file) {
    return file.noStats ? {} : { size: file.size, updatedAt: file.updatedAt };
  }
  function putFile(relativePath, value, noStats = false) {
    const data = value.startsWith('data:')
      ? value
      : `data:image/png;base64,${Buffer.from(value).toString('base64')}`;
    state.files.set(relativePath, {
      data,
      size: Buffer.from(data.split(',')[1], 'base64').length,
      updatedAt: new Date(1700000000000 + ++state.clock * 1000).toISOString(),
      noStats,
    });
  }
  const client = { storage: { from: () => ({
    upload: async (objectPath, blob) => {
      state.uploads.push({ path: objectPath, contents: await blob.text() });
      if (state.uploadHook) await state.uploadHook();
      if (state.uploadError) return { error: { message: state.uploadError } };
      state.remote.set(objectPath, blob);
      return { error: null };
    },
    download: async (objectPath) => {
      state.downloads.push(objectPath);
      return state.downloadError
        ? { error: { message: state.downloadError }, data: null }
        : { data: state.remote.get(objectPath) ?? new Blob(['remote-image'], { type: 'image/png' }), error: null };
    },
  }) } };
  const imports = {
    '@/lib/auth': { getActiveSession: async () => state.session },
    '@/lib/billing': {},
    '@/lib/electron': { getElectronAPI: () => api },
    '@/lib/supabase': {
      createAuthedSupabaseBrowserClient: async () => client,
      supabaseConfig: { url: 'https://project.example', isConfigured: true },
      VAULT_ASSETS_BUCKET: 'vault-assets',
    },
    '@/lib/syncAccount': { requireCompatibleSyncAccount: () => undefined },
  };
  function load() {
    const exports = {};
    const context = vm.createContext({
      exports,
      require: (name) => {
        assert.ok(imports[name], `Unexpected import: ${name}`);
        return imports[name];
      },
      window: { localStorage: {
        getItem: (key) => persisted.get(key) ?? null,
        setItem: (key, value) => persisted.set(key, value),
      } },
      Blob, TextEncoder, URLSearchParams, fetch, crypto: webcrypto,
      FileReader: class {
        readAsDataURL(blob) {
          blob.arrayBuffer().then((contents) => {
            this.result = `data:${blob.type};base64,${Buffer.from(contents).toString('base64')}`;
            this.onload();
          }).catch((error) => { this.error = error; this.onerror(); });
        }
      },
    });
    vm.runInContext(compiled, context);
    return exports;
  }
  return { state, persisted, putFile, load, config: imports['@/lib/supabase'].supabaseConfig, sync: load() };
}

test('confirmed assets persist across reloads and unchanged reconciliation sends no upload', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one');
  assert.equal((await h.sync.pushAssetsForItems([item, item])).length, 0);
  assert.equal(h.state.uploads.length, 1);
  const reads = h.state.reads.length;
  await h.sync.syncAssetsForItems([item]);
  await h.load().pushAssetsForItems([item]);
  assert.equal(h.state.uploads.length, 1);
  assert.equal(h.state.reads.length, reads, 'stat checks avoid encoding unchanged files');
});

test('changed files at the same path and newly referenced files upload', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one');
  await h.sync.pushAssetsForItems([item]);
  h.putFile(item.imageUrl, 'image-two');
  h.putFile('metadata/new.png', 'new-image');
  await h.sync.syncAssetsForItems([{ ...item, metadata: { image: 'metadata/new.png' } }]);
  assert.equal(h.state.uploads.length, 3);
  assert.equal(h.state.uploads[1].contents, 'image-two');
});

test('rewriting identical bytes updates the stat fingerprint without reuploading', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one');
  await h.sync.pushAssetsForItems([item]);
  h.putFile(item.imageUrl, 'image-one');
  await h.sync.syncAssetsForItems([item]);
  const reads = h.state.reads.length;
  await h.load().syncAssetsForItems([item]);
  assert.equal(h.state.uploads.length, 1);
  assert.equal(h.state.reads.length, reads);
});

test('failed uploads remain eligible for retry', async () => {
  const h = harness({ uploadError: 'offline' });
  h.putFile(item.imageUrl, 'image-one');
  assert.match((await h.sync.pushAssetsForItems([item]))[0], /offline/);
  h.state.uploadError = null;
  await h.sync.pushAssetsForItems([item]);
  await h.sync.pushAssetsForItems([item]);
  assert.equal(h.state.uploads.length, 2);
});

test('missing local assets download even when remembered and are not reuploaded', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one');
  await h.sync.pushAssetsForItems([item]);
  h.state.files.delete(item.imageUrl);
  await h.sync.syncAssetsForItems([item]);
  assert.equal(h.state.downloads.length, 1);
  assert.ok(h.state.files.has(item.imageUrl));
  await h.load().syncAssetsForItems([item]);
  assert.equal(h.state.uploads.length, 1);
});

test('failed downloads keep missing assets eligible for retry', async () => {
  const h = harness({ downloadError: 'offline' });
  assert.match((await h.sync.syncAssetsForItems([item]))[0], /offline/);
  h.state.downloadError = null;
  await h.sync.syncAssetsForItems([item]);
  assert.equal(h.state.downloads.length, 2);
  assert.equal(h.state.uploads.length, 0);
});

test('asset manifests are isolated by account, project, and vault directory', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one');
  await h.sync.pushAssetsForItems([item]);
  h.state.session = { ...h.state.session, user: { id: 'user-b' } };
  await h.sync.pushAssetsForItems([item]);
  h.state.vaultPath = '/vault-b';
  await h.sync.pushAssetsForItems([item]);
  h.config.url = 'https://other-project.example';
  await h.sync.pushAssetsForItems([item]);
  assert.equal(h.state.uploads.length, 4);
  assert.equal(h.state.uploads[1].path, 'user-b/images/example.png');
  assert.equal(h.persisted.size, 4);
});

test('overlapping requests serialize and avoid duplicate uploads', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one');
  await Promise.all([
    h.sync.pushAssetsForItems([item]),
    h.sync.syncAssetsForItems([item]),
    h.sync.pushAssetsForItems([item]),
  ]);
  assert.equal(h.state.uploads.length, 1);
});

test('a file changed during an upload is uploaded by the queued operation', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one');
  h.state.uploadHook = async () => {
    h.state.uploadHook = null;
    h.putFile(item.imageUrl, 'image-two');
  };
  await Promise.all([h.sync.pushAssetsForItems([item]), h.sync.pushAssetsForItems([item])]);
  assert.deepEqual(h.state.uploads.map((entry) => entry.contents), ['image-one', 'image-two']);
});

test('older file bridges without stat metadata use a content fingerprint', async () => {
  const h = harness();
  h.putFile(item.imageUrl, 'image-one', true);
  await h.sync.pushAssetsForItems([item]);
  await h.load().pushAssetsForItems([item]);
  h.putFile(item.imageUrl, 'image-two', true);
  await h.sync.pushAssetsForItems([item]);
  assert.equal(h.state.uploads.length, 2);
});
