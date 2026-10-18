const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const ts = require('typescript');

function load(file, imports, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, { exports, console, Date, ...globals, require: (name) => imports[name] ?? {} });
  return exports;
}
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const clone = (value) => JSON.parse(JSON.stringify(value));
const createdAt = '2026-10-17T12:00:00.000Z';
const { mergeCollectionRecords } = load('apps/web/src/lib/sync.ts', {});
const media = load('apps/web/src/lib/media.ts', {});
const item = (id, type = 'note') => ({ id, type, content: id, tags: [], createdAt, updatedAt: createdAt });

function harness() {
  const disk = { items: [item('existing')], folders: [], pages: [] };
  const events = new Map(), notifications = [];
  const files = new Map(), downloads = [];
  const started = deferred(), network = deferred(), downloadStarted = deferred(), download = deferred();
  let pauseMedia = false;
  const api = { getSettings: async () => ({}), setSettings: async () => {},
    addItem: async (record) => { disk.items.push(clone(record)); },
    updateItem: async (record) => { disk.items = disk.items.map((entry) => entry.id === record.id ? clone(record) : entry); },
    deleteItem: async (id) => { disk.items = disk.items.filter((entry) => entry.id !== id); },
    getStoragePath: async () => '/vault',
    vaultFileExists: async (path) => ({ success: true, exists: files.has(path), ...(files.get(path) ?? {}) }),
    readVaultFile: async (path) => files.has(path)
      ? { success: true, ...files.get(path) } : { success: false },
    writeVaultFile: async (path, data) => {
      files.set(path, { data, size: Buffer.from(data.split(',')[1], 'base64').length, updatedAt: createdAt });
      return { success: true };
    },
  };
  for (const collection of ['items', 'folders', 'pages']) {
    const suffix = collection[0].toUpperCase() + collection.slice(1);
    api[`load${suffix}`] = async () => clone(disk[collection]);
    api[`save${suffix}`] = async (records) => { disk[collection] = clone(records); };
  }
  const window = { electronAPI: api,
    addEventListener: (name, callback) => events.set(name, callback),
    removeEventListener: (name) => events.delete(name),
    dispatchEvent: (event) => { notifications.push(event.type); events.get(event.type)?.(); },
  };
  // Use the actual asset synchronizer so the UI readiness assertion includes MP3 downloads.
  const { syncAssetsForItems } = load('apps/web/src/lib/sync.ts', {
    '@/lib/auth': { getActiveSession: async () => ({ accessToken: 'token', user: { id: 'user-a' } }) },
    '@/lib/electron': { getElectronAPI: () => api },
    '@/lib/syncAccount': { requireCompatibleSyncAccount: () => {} },
    '@/lib/supabase': {
      supabaseConfig: { url: 'https://project.example', isConfigured: true },
      VAULT_ASSETS_BUCKET: 'vault-assets',
      createAuthedSupabaseBrowserClient: async () => ({ storage: { from: () => ({
        download: async (path) => {
          downloads.push(path);
          if (pauseMedia) { downloadStarted.resolve(); await download.promise; }
          return { error: null, data: new Blob([path.endsWith('.mp3') ? 'ID3 audio bytes' : 'image bytes'], {
            type: path.endsWith('.mp3') ? 'audio/mpeg' : 'image/jpeg',
          }) };
        },
      }) } }),
    },
  }, { window, Blob, TextEncoder, crypto: webcrypto,
    FileReader: class {
      readAsDataURL(blob) {
        blob.arrayBuffer().then((data) => {
          this.result = `data:${blob.type};base64,${Buffer.from(data).toString('base64')}`;
          this.onload();
        }).catch((error) => { this.error = error; this.onerror(); });
      }
    },
  });
  const storage = load('apps/web/src/lib/storage.ts', {
    '@/lib/electron': { getElectronAPI: () => api },
    '@/lib/sync': {
      mergeCollectionRecords, pushCollectionRecords: async () => {}, pushAssetsForItems: async () => {}, pushDeletedRecord: async () => {},
      syncAssetsForItems,
      syncVaultSnapshot: async (snapshot) => {
        started.resolve(); await network.promise;
        return { success: true, pushed: 0, pulled: 1, deleted: 0,
          snapshot: { ...snapshot, items: [...snapshot.items, item('shortcut-remote', 'link')] } };
      },
    },
    '@/lib/syncAccount': { recordPendingDeletion: () => ({ deletedAt: new Date().toISOString() }) },
  }, { window, CustomEvent: class { constructor(type) { this.type = type; } } });

  // Exercise useItems' actual sync-complete listener, which refreshes mounted UI.
  const state = []; let index = 0; const effects = [];
  const react = {
    useState(initial) { const slot = index++; if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
      return [state[slot], (value) => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }]; },
    useRef: (value) => ({ current: value }), useMemo: (fn) => fn(), useCallback: (fn) => fn,
    useEffect: (fn) => effects.push(fn),
  };
  const { useItems } = load('apps/web/src/hooks/useItems.ts', {
    react, '@/lib/storage': storage, '@/lib/electron': { getElectronAPI: () => api },
    '@/lib/media': media, '@/lib/mediaImport': { readAudioMetadata: async () => ({}) },
    '@/lib/settings': { useSettings: () => ({ settings: { inputBarPosition: 'bottom' } }) },
    '@/hooks/useImageSearch': { useImageSearch: () => ({ status: { busy: false }, scores: new Map(), texts: new Map() }) },
  }, { window, fetch });
  const render = () => { index = 0; return useItems(); };
  render(); effects[0]();
  return { storage, disk, files, downloads, notifications, render, started, network, downloadStarted, download,
    pauseMedia: () => { pauseMedia = true; } };
}

test('iPhone image and link inserts appear in a mounted Recent list after media is ready', async () => {
  const h = harness();
  h.pauseMedia();
  const photo = { ...item('shortcut-photo', 'image'), imageUrl: 'images/shortcut-photo.jpg', size: 1234 };
  const link = { ...item('shortcut-link', 'link'), content: 'https://example.com/article' };
  const updating = h.storage.applyRemoteVaultRecords([photo, link].map((record) => ({
    collection: 'items', record_id: record.id, payload: record, updated_at: createdAt, deleted_at: null,
  })));
  await h.downloadStarted.promise;
  assert.equal(h.notifications.length, 0, 'UI notified before the image download finished');
  h.download.resolve(); await updating;
  await new Promise(setImmediate);
  assert.equal(h.notifications.length, 1);
  const visible = h.render().displayItems;
  assert.ok(visible.some((record) => record.id === photo.id && record.imageUrl === photo.imageUrl));
  assert.ok(visible.some((record) => record.id === link.id && record.content === link.content));
});

test('iPhone MP3 and plain text appear live after the audio is downloaded and ready to play', async () => {
  const h = harness();
  await new Promise(setImmediate);
  h.pauseMedia();
  const audio = { ...item('shortcut-audio', 'audio'), content: 'recording.mp3',
    imageUrl: 'audios/shortcut-audio.mp3', size: 3141 };
  const text = { ...item('shortcut-text'), content: 'Remember this idea.\nKeep the whole text, including https://example.com. ✨' };
  const updating = h.storage.applyRemoteVaultRecords([audio, text].map((record) => ({
    collection: 'items', record_id: record.id, payload: record, updated_at: createdAt, deleted_at: null,
  })));
  await h.downloadStarted.promise;
  assert.deepEqual(h.downloads, ['user-a/audios/shortcut-audio.mp3']);
  assert.equal(h.notifications.length, 0);
  assert.equal(h.render().displayItems.some((record) => record.id === audio.id), false,
    'The mounted list must not present an unready audio capture');
  h.download.resolve();
  const result = await updating;
  assert.equal(result.mediaErrors.length, 0);
  await new Promise(setImmediate);
  const visible = h.render().displayItems;
  const capturedAudio = visible.find((record) => record.id === audio.id);
  assert.equal(capturedAudio.type, 'audio');
  assert.equal(capturedAudio.content, 'recording.mp3');
  assert.equal(capturedAudio.imageUrl, audio.imageUrl);
  assert.equal(capturedAudio.size, 3141);
  assert.equal(media.getImageUrl(capturedAudio.imageUrl), 'vaulty-image://audios/shortcut-audio.mp3');
  assert.match(h.files.get(audio.imageUrl).data, /^data:audio\/mpeg;base64,/);
  assert.equal(visible.find((record) => record.id === text.id).content, text.content);
  assert.equal(visible.find((record) => record.id === text.id).type, 'note');
  assert.equal(h.notifications.length, 1);
});

test('an incoming capture cannot overwrite a local creation, edit or deletion made during reconciliation', async () => {
  for (const change of ['create', 'edit', 'delete']) {
    const h = harness();
    const syncing = h.storage.syncVaultNow();
    await h.started.promise;
    const existing = (await h.storage.loadItems())[0];
    if (change === 'create') await h.storage.addItem({ ...item('local-new'), createdAt: new Date(createdAt) });
    if (change === 'edit') await h.storage.updateItem({ ...existing, content: 'Local edit' });
    if (change === 'delete') await h.storage.deleteItem(existing.id);
    h.network.resolve(); await syncing;
    assert.ok(h.disk.items.some((record) => record.id === 'shortcut-remote'));
    if (change === 'create') assert.ok(h.disk.items.some((record) => record.id === 'local-new'));
    if (change === 'edit') assert.equal(h.disk.items.find((record) => record.id === 'existing').content, 'Local edit');
    if (change === 'delete') assert.equal(h.disk.items.some((record) => record.id === 'existing'), false);
  }
});
