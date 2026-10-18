const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function repairHarness(initialItems, { metadata = {}, failRead = false, parser, desktop = true, saveCover } = {}) {
  let records = initialItems;
  let index = 0;
  const hooks = [];
  const effects = [];
  const reads = [];
  const fetches = [];
  const updates = [];
  const covers = [];
  const added = [];
  const window = new EventTarget();
  const api = {
    async readVaultFile(relativePath) {
      reads.push(relativePath);
      return (typeof failRead === 'function' ? failRead() : failRead)
        ? { success: false } : { success: true, data: 'data:audio/mpeg;base64,AQ==' };
    },
  };
  const dependenciesMatch = (a, b) => a && b.every((value, i) => Object.is(value, a[i]));
  const react = {
    useState(initial) {
      const i = index++;
      const state = hooks[i] ??= { value: initial };
      return [state.value, (next) => { state.value = typeof next === 'function' ? next(state.value) : next; }];
    },
    useRef(initial) { const i = index++; return hooks[i] ??= { current: initial }; },
    useMemo(fn) { index++; return fn(); },
    useCallback(fn, dependencies) {
      const i = index++;
      if (!dependenciesMatch(hooks[i]?.dependencies, dependencies)) hooks[i] = { fn, dependencies };
      return hooks[i].fn;
    },
    useEffect(fn, dependencies) {
      const i = index++;
      if (!dependenciesMatch(hooks[i]?.dependencies, dependencies)) {
        hooks[i] = { dependencies };
        effects.push(fn);
      }
    },
  };
  const filename = path.join(__dirname, '../apps/web/src/hooks/useItems.ts');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const mocks = {
    react,
    '@/lib/utils': { generateId: () => 'new-track' },
    '@/hooks/useImageSearch': { useImageSearch: () => ({ scores: new Map(), texts: new Map(), status: { busy: false }, retry() {} }) },
    '@/lib/search': {},
    '@/lib/settings': { useSettings: () => ({ settings: {} }) },
    '@/lib/electron': { getElectronAPI: () => desktop ? api : null },
    '@/lib/media': { getVaultAssetRelativePath(value) {
      if (/^(https?:|data:|blob:)/.test(value)) return null;
      const match = /(?:^|\/)(audios\/[^/]+)$/.exec(value);
      return match?.[1] ?? null;
    } },
    '@/lib/mediaImport': { readAudioMetadata: async (blob) => parser ? parser(blob) : metadata },
    '@/lib/storage': {
      VAULTY_SYNC_COMPLETE_EVENT: 'sync-complete',
      loadItems: async () => records,
      addItem: async (item) => { added.push(item); records = [...records, item]; },
      saveAudio: async (_data, name) => ({ path: `/vault/audios/${name}`, size: 2 }),
      updateItem: async (item) => {
        updates.push(item);
        records = records.map((stored) => stored.id === item.id ? item : stored);
      },
      saveAudioImage: async (data, name) => {
        covers.push({ data, name });
        return saveCover ? saveCover(data, name) : { path: `/vault/audios/${name}`, size: 2 };
      },
    },
  };
  vm.runInNewContext(source, {
    exports, window, console,
    fetch: async (url) => { fetches.push(url); return { blob: async () => new Blob(['audio']) }; },
    require(name) {
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected hook import: ${name}`);
    },
  }, { filename });
  const render = () => { index = 0; return exports.useItems(); };
  render();
  const mountEffect = effects[0];
  const cleanup = mountEffect();
  return {
    reads, fetches, updates, covers, added, render, cleanup,
    runMountAgain() { mountEffect(); },
    syncComplete() { window.dispatchEvent(new Event('sync-complete')); },
    replaceRecords(items) { records = items; },
  };
}

const audio = (overrides = {}) => ({
  id: 'track', type: 'audio', content: 'My caption', tags: [], createdAt: new Date(),
  imageUrl: '/vault/audios/1700_ariana_grande_-_ridiculous.mp3', ...overrides,
});

async function settle() {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

test('existing audio missing tags is repaired locally, with its caption and artwork MIME preserved', async () => {
  const h = repairHarness([audio({ metadata: { title: 'ariana_grande_-_ridiculous.mp3' } })], {
    metadata: { title: 'Ridiculous', artist: 'Ariana Grande', album: 'Unreleased', year: '2015', image: 'data:image/png;base64,AQ==' },
  });
  await settle();
  assert.deepEqual(h.reads, ['audios/1700_ariana_grande_-_ridiculous.mp3']);
  assert.deepEqual(h.fetches, ['data:audio/mpeg;base64,AQ==']);
  assert.equal(h.updates.length, 1);
  assert.equal(h.updates[0].content, 'My caption');
  assert.equal(h.updates[0].metadata.title, 'Ridiculous');
  assert.equal(h.updates[0].metadata.artist, 'Ariana Grande');
  assert.equal(h.updates[0].metadata.album, 'Unreleased');
  assert.equal(h.updates[0].metadata.year, '2015');
  assert.equal(h.covers[0].name, 'track_cover.png');
  assert.equal(h.render().items[0].metadata.image, '/vault/audios/track_cover.png');
  h.cleanup();
});

test('repair fills missing fields without replacing valid metadata or existing covers', async () => {
  const h = repairHarness([audio({ metadata: { title: 'My title', album: 'My album', image: '/vault/audios/existing.jpg' } })], {
    metadata: { title: 'Embedded title', artist: 'Ariana Grande', album: 'Embedded album', image: 'data:image/png;base64,AQ==' },
  });
  await settle();
  assert.equal(h.updates[0].metadata.title, 'My title');
  assert.equal(h.updates[0].metadata.artist, 'Ariana Grande');
  assert.equal(h.updates[0].metadata.album, 'My album');
  assert.equal(h.updates[0].metadata.image, '/vault/audios/existing.jpg');
  assert.equal(h.covers.length, 0);
  h.cleanup();
});

test('filename fallbacks containing spaces are recognized after storage sanitizes their paths', async () => {
  const h = repairHarness([audio({
    imageUrl: '/vault/audios/1700_Ariana_Grande_-_Ridiculous.mp3',
    metadata: { title: 'Ariana Grande - Ridiculous.mp3', artist: 'Ariana Grande' },
  })], { metadata: { title: 'Ridiculous', artist: 'Ariana Grande' } });
  await settle();
  assert.equal(h.updates.length, 1);
  assert.equal(h.updates[0].metadata.title, 'Ridiculous');
  h.cleanup();
});

test('complete metadata, nonaudio records, cloud URLs, and browser-only sessions do not read audio files', async () => {
  const h = repairHarness([
    audio({ metadata: { title: 'Ridiculous', artist: 'Ariana Grande' } }),
    audio({ id: 'cloud', imageUrl: 'https://example.com/track.mp3' }),
    audio({ id: 'note', type: 'note' }),
  ]);
  const browser = repairHarness([audio()], { desktop: false });
  await settle();
  assert.equal(h.reads.length, 0);
  assert.equal(h.fetches.length, 0);
  assert.equal(browser.reads.length, 0);
  h.cleanup();
  browser.cleanup();
});

test('unsupported tags and missing local files preserve existing metadata without writes', async () => {
  for (const failRead of [false, true]) {
    const original = audio({ metadata: { title: 'ariana_grande_-_ridiculous.mp3', album: 'Keep album' } });
    const h = repairHarness([original], { failRead });
    await settle();
    assert.equal(h.updates.length, 0);
    assert.equal(h.render().items[0].metadata.album, 'Keep album');
    h.cleanup();
  }
});

test('mount replay and subsequent sync events never repeatedly parse or update audio', async () => {
  const h = repairHarness([audio()], { metadata: { title: 'Ridiculous', artist: 'Ariana Grande' } });
  h.runMountAgain();
  await settle();
  h.syncComplete();
  h.syncComplete();
  await settle();
  assert.equal(h.reads.length, 1);
  assert.equal(h.updates.length, 1);
  h.cleanup();
});

test('a new MP3 capture receives embedded tags and art while the list stays mounted', async () => {
  const h = repairHarness([], {
    metadata: { title: 'Captured song', artist: 'Captured artist', image: 'data:image/jpeg;base64,AQ==' },
  });
  await settle();
  assert.equal(h.reads.length, 0);
  h.replaceRecords([audio({ imageUrl: 'audios/shortcut-capture.mp3', content: 'recording.mp3' })]);
  h.syncComplete();
  await settle();
  const visible = h.render().items[0];
  assert.equal(visible.imageUrl, 'audios/shortcut-capture.mp3');
  assert.equal(visible.content, 'recording.mp3');
  assert.equal(visible.metadata.title, 'Captured song');
  assert.equal(visible.metadata.artist, 'Captured artist');
  assert.equal(visible.metadata.image, '/vault/audios/track_cover.jpg');
  h.syncComplete();
  await settle();
  assert.equal(h.reads.length, 1, 'Subsequent sync events reuse the parsed metadata');
  assert.equal(h.updates.length, 1);
  h.cleanup();
});

test('a missing remote MP3 is retried when its download becomes available', async () => {
  let downloading = true;
  const h = repairHarness([audio()], {
    failRead: () => downloading,
    metadata: { title: 'Downloaded song', artist: 'Downloaded artist' },
  });
  await settle();
  assert.equal(h.reads.length, 1);
  assert.equal(h.updates.length, 0);
  downloading = false;
  h.syncComplete();
  await settle();
  assert.equal(h.reads.length, 2);
  assert.equal(h.render().items[0].metadata.title, 'Downloaded song');
  h.cleanup();
});

test('a deletion or caption edit during parsing is preserved when repair completes', async () => {
  for (const deleted of [false, true]) {
    let finish;
    const metadataPromise = new Promise((resolve) => { finish = resolve; });
    const original = audio();
    const h = repairHarness([original], { parser: () => metadataPromise });
    await settle();
    h.replaceRecords(deleted ? [] : [{ ...original, content: 'Edited caption' }]);
    h.syncComplete();
    await settle();
    finish({ title: 'Ridiculous', artist: 'Ariana Grande' });
    await settle();
    assert.equal(h.updates.length, deleted ? 0 : 1);
    if (!deleted) assert.equal(h.updates[0].content, 'Edited caption');
    h.cleanup();
  }
});

test('caption and existing cover edits made while saving recovered artwork are preserved', async () => {
  let finish;
  const coverPromise = new Promise((resolve) => { finish = resolve; });
  const original = audio();
  const h = repairHarness([original], {
    metadata: { title: 'Ridiculous', artist: 'Ariana Grande', image: 'data:image/png;base64,AQ==' },
    saveCover: () => coverPromise,
  });
  await settle();
  assert.equal(h.covers.length, 1);
  h.replaceRecords([{ ...original, content: 'Edited caption', metadata: { image: '/vault/audios/custom.jpg' } }]);
  h.syncComplete();
  await settle();
  finish({ path: '/vault/audios/track_cover.png', size: 2 });
  await settle();
  assert.equal(h.updates[0].content, 'Edited caption');
  assert.equal(h.updates[0].metadata.image, '/vault/audios/custom.jpg');
  h.cleanup();
});

test('new audio uploads save covers using their embedded MIME type without mutating provided tags', async () => {
  const h = repairHarness([]);
  await settle();
  for (const [format, extension] of [['png', 'png'], ['jpeg', 'jpg']]) {
    const metadata = { title: 'Ridiculous', artist: 'Ariana Grande', image: `data:image/${format};base64,AQ==` };
    await h.render().handleAddItem('Caption', [], 'audio', 'data:audio/mpeg;base64,AQ==', 'track.mp3', metadata);
    assert.ok(h.covers.at(-1).name.endsWith(`_cover.${extension}`));
    assert.ok(h.added.at(-1).metadata.image.endsWith(`_cover.${extension}`));
    assert.equal(metadata.image, `data:image/${format};base64,AQ==`);
  }
  h.cleanup();
});
