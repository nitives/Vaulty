const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const articleUrl = 'https://www.dazeddigital.com/life-culture/article/70859/1/gta-6-grand-theft-auto-vi-rockstar-exclusive-deep-dive-game-unparalleled-world';
const articleMetadata = {
  siteName: 'Dazed',
  title: 'Inside Grand Theft Auto VI',
  description: 'A deep dive into the world of GTA VI.',
  image: '/vault/images/shortcut-link-og.jpg',
};

const link = (overrides = {}) => ({
  id: 'shortcut-link', type: 'link', content: articleUrl, tags: [],
  createdAt: new Date('2026-10-18T12:00:00Z'), ...overrides,
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function repairHarness(initialItems, { metadata = articleMetadata, fetchMetadata, desktop = true } = {}) {
  let records = initialItems;
  let index = 0;
  const hooks = [];
  const effects = [];
  const fetches = [];
  const updates = [];
  const audioReads = [];
  const window = new EventTarget();
  const api = {
    async fetchMetadata(url, id) {
      fetches.push({ url, id });
      return fetchMetadata ? fetchMetadata(url, id) : metadata;
    },
    async readVaultFile(relativePath) {
      audioReads.push(relativePath);
      return { success: false };
    },
  };
  if (desktop) window.electronAPI = api;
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
    '@/lib/utils': { generateId: () => 'new-item' },
    '@/hooks/useImageSearch': { useImageSearch: () => ({ scores: new Map(), texts: new Map(), status: { busy: false }, retry() {} }) },
    '@/lib/search': {},
    '@/lib/settings': { useSettings: () => ({ settings: {} }) },
    '@/lib/electron': { getElectronAPI: () => desktop ? api : null },
    '@/lib/media': { getVaultAssetRelativePath: (value) => value.startsWith('audios/') ? value : null },
    '@/lib/mediaImport': { readAudioMetadata: async () => { throw new Error('Unexpected audio parse'); } },
    '@/lib/storage': {
      VAULTY_SYNC_COMPLETE_EVENT: 'sync-complete',
      loadItems: async () => records,
      updateItem: async (item) => {
        updates.push(item);
        records = records.map((stored) => stored.id === item.id ? item : stored);
      },
    },
  };
  vm.runInNewContext(source, {
    exports, window, console,
    require(name) {
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected hook import: ${name}`);
    },
  }, { filename });
  const render = () => { index = 0; return exports.useItems(); };
  render();
  const mountEffect = effects[0];
  const cleanups = [mountEffect()];
  return {
    fetches, updates, audioReads, render,
    cleanup() { for (const cleanup of cleanups) cleanup?.(); },
    runMountAgain() { cleanups.push(mountEffect()); },
    syncComplete() { window.dispatchEvent(new Event('sync-complete')); },
    replaceRecords(items) { records = items; },
    records() { return records; },
  };
}

async function settle() {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

test('a Shortcut link arriving through live sync receives persisted and visible OG metadata', async () => {
  const h = repairHarness([]);
  await settle();
  h.replaceRecords([link()]);
  h.syncComplete();
  await settle();

  assert.deepEqual(h.fetches, [{ url: articleUrl, id: 'shortcut-link' }]);
  assert.equal(h.updates.length, 1);
  for (const [field, value] of Object.entries(articleMetadata)) {
    assert.equal(h.records()[0].metadata[field], value, `${field} is persisted`);
    assert.equal(h.render().items[0].metadata[field], value, `${field} is visible without remounting`);
  }
  assert.equal(h.render().items[0].content, articleUrl);
  h.cleanup();
});

test('opening Vaulty repairs a link captured while the desktop was closed', async () => {
  const h = repairHarness([link()]);
  await settle();
  assert.equal(h.fetches.length, 1);
  assert.equal(h.updates.length, 1);
  assert.equal(h.render().items[0].metadata.title, articleMetadata.title);
  assert.equal(h.render().items[0].metadata.description, articleMetadata.description);
  assert.equal(h.render().items[0].metadata.image, articleMetadata.image);
  h.cleanup();
});

test('repair fills absent preview fields without replacing existing title or artwork', async () => {
  const h = repairHarness([link({ metadata: {
    title: 'My chosen title',
    image: '/vault/images/custom.jpg',
    description: '   ',
    artist: 'Keep unrelated metadata',
  } })], { metadata: {
    ...articleMetadata,
    description: `  ${articleMetadata.description}  `,
    siteName: ' Dazed ',
  } });
  await settle();
  const current = h.render().items[0];
  assert.equal(h.updates.length, 1);
  assert.equal(current.metadata.title, 'My chosen title');
  assert.equal(current.metadata.image, '/vault/images/custom.jpg');
  assert.equal(current.metadata.artist, 'Keep unrelated metadata');
  assert.equal(current.metadata.description, articleMetadata.description);
  assert.equal(current.metadata.siteName, 'Dazed');
  h.cleanup();
});

test('complete link metadata is reused without fetching on startup or sync', async () => {
  const h = repairHarness([link({ metadata: { ...articleMetadata } })]);
  await settle();
  h.syncComplete();
  await settle();
  assert.equal(h.fetches.length, 0);
  assert.equal(h.updates.length, 0);
  h.cleanup();
});

test('mount replay and repeated sync events share one metadata request for an unchanged link', async () => {
  const result = deferred();
  const h = repairHarness([link()], { fetchMetadata: () => result.promise });
  h.runMountAgain();
  h.syncComplete();
  h.syncComplete();
  await settle();
  assert.equal(h.fetches.length, 1, 'Concurrent repair attempts are deduplicated');

  result.resolve(articleMetadata);
  await settle();
  h.syncComplete();
  h.syncComplete();
  await settle();
  assert.equal(h.fetches.length, 1, 'Successful repairs are reused on later syncs');
  assert.equal(h.updates.length, 1);
  h.cleanup();
});

test('a failed or empty metadata response is retried on the next sync', async () => {
  for (const firstResponse of ['reject', undefined, {}, { title: ' ', description: '\n', image: '' }]) {
    let attempt = 0;
    const h = repairHarness([link()], { fetchMetadata: async () => {
      attempt++;
      if (attempt > 1) return articleMetadata;
      if (firstResponse === 'reject') throw new Error('Offline');
      return firstResponse;
    } });
    await settle();
    assert.equal(h.fetches.length, 1);
    assert.equal(h.updates.length, 0);
    h.syncComplete();
    await settle();
    assert.equal(h.fetches.length, 2);
    assert.equal(h.updates.length, 1);
    assert.equal(h.render().items[0].metadata.title, articleMetadata.title);
    h.cleanup();
  }
});

test('deleting an item while metadata loads never restores it', async () => {
  const result = deferred();
  const h = repairHarness([link()], { fetchMetadata: () => result.promise });
  await settle();
  h.replaceRecords([]);
  h.syncComplete();
  await settle();
  result.resolve(articleMetadata);
  await settle();
  assert.equal(h.updates.length, 0);
  assert.equal(h.records().length, 0);
  assert.equal(h.render().items.length, 0);
  h.cleanup();
});

test('editing tags, page, or individual metadata fields during a request preserves those changes', async () => {
  const result = deferred();
  const original = link({ pageId: 'before' });
  const h = repairHarness([original], { fetchMetadata: () => result.promise });
  await settle();
  h.replaceRecords([{
    ...original,
    tags: ['edited'],
    pageId: 'after',
    metadata: { title: 'My edited title', image: '/vault/images/custom.jpg', artist: 'Keep unrelated metadata' },
  }]);
  h.syncComplete();
  await settle();
  result.resolve(articleMetadata);
  await settle();

  assert.equal(h.updates.length, 1);
  for (const current of [h.records()[0], h.render().items[0]]) {
    assert.deepEqual(current.tags, ['edited']);
    assert.equal(current.pageId, 'after');
    assert.equal(current.metadata.title, 'My edited title');
    assert.equal(current.metadata.image, '/vault/images/custom.jpg');
    assert.equal(current.metadata.artist, 'Keep unrelated metadata');
    assert.equal(current.metadata.description, articleMetadata.description);
    assert.equal(current.metadata.siteName, articleMetadata.siteName);
  }
  h.cleanup();
});

test('changing the URL while metadata loads does not attach the old page preview', async () => {
  const oldResult = deferred();
  const newResult = deferred();
  const nextUrl = 'https://example.com/new-page';
  const h = repairHarness([link()], { fetchMetadata: (url) => url === articleUrl ? oldResult.promise : newResult.promise });
  await settle();
  h.replaceRecords([link({ content: nextUrl })]);
  h.syncComplete();
  await settle();
  assert.equal(h.fetches.length, 2, 'A new URL gets its own preview request');

  oldResult.resolve(articleMetadata);
  await settle();
  assert.equal(h.updates.length, 0);
  assert.equal(h.records()[0].content, nextUrl);
  assert.equal(h.render().items[0].metadata, undefined);

  newResult.resolve({ title: 'The new page', image: '/vault/images/new-page.jpg' });
  await settle();
  assert.equal(h.updates.length, 1);
  assert.equal(h.records()[0].content, nextUrl);
  assert.equal(h.render().items[0].metadata.title, 'The new page');
  h.cleanup();
});

test('a concurrent type change and browser-only or nonlink records receive no link preview writes', async () => {
  const result = deferred();
  const h = repairHarness([link()], { fetchMetadata: () => result.promise });
  await settle();
  h.replaceRecords([link({ type: 'note' })]);
  h.syncComplete();
  await settle();
  result.resolve(articleMetadata);
  await settle();
  assert.equal(h.updates.length, 0);
  assert.equal(h.render().items[0].type, 'note');
  h.cleanup();

  const browser = repairHarness([link()], { desktop: false });
  const otherItems = repairHarness([
    link({ id: 'note', type: 'note' }),
    link({ id: 'invalid', content: 'just text' }),
    link({ id: 'image', type: 'image', content: '' }),
    link({ id: 'audio', type: 'audio', content: 'song.mp3', imageUrl: 'audios/song.mp3', metadata: { title: 'A song', artist: 'An artist' } }),
  ]);
  await settle();
  assert.equal(browser.fetches.length, 0);
  assert.equal(otherItems.fetches.length, 0);
  assert.equal(otherItems.audioReads.length, 0, 'Complete audio metadata is untouched');
  assert.equal(otherItems.updates.length, 0);
  browser.cleanup();
  otherItems.cleanup();
});
