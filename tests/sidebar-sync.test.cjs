const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, imports) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, { exports, console, Date, require: (name) => imports[name] ?? {} });
  return exports;
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
const clone = (value) => JSON.parse(JSON.stringify(value));
const createdAt = '2026-10-17T12:00:00.000Z';
const folder = (id, order) => ({ id, name: id, sidebarOrder: order, parentFolderId: null, createdAt, updatedAt: createdAt });
const page = (id, order) => ({ id, name: id, sidebarOrder: order, folderId: null, createdAt, updatedAt: createdAt });
const { getSidebarEntries, moveSidebarEntry } = load('apps/web/src/lib/sidebar-order.ts', {});
const { mergeCollectionRecords } = load('apps/web/src/lib/sync.ts', {});
const ids = (state) => Array.from(getSidebarEntries(state.folders, state.pages, null), (entry) => entry.id);

function harness() {
  const disk = { items: [], folders: [folder('a', 0), folder('b', 2)], pages: [page('random', 1)] };
  const started = deferred(), network = deferred();
  const pushes = [];
  let beforeSave = async () => {};
  const api = { getSettings: async () => ({}), setSettings: async () => {} };
  for (const collection of ['items', 'folders', 'pages']) {
    const suffix = collection[0].toUpperCase() + collection.slice(1);
    api[`load${suffix}`] = async () => clone(disk[collection]);
    api[`save${suffix}`] = async (records) => {
      await beforeSave(collection, records);
      disk[collection] = clone(records);
    };
  }
  const storage = load('apps/web/src/lib/storage.ts', {
    '@/lib/electron': { getElectronAPI: () => api },
    '@/lib/sync': {
      mergeCollectionRecords,
      pushCollectionRecords: async (collection, records) => { pushes.push({ collection, records: clone(records) }); },
      pushDeletedRecords: async () => {},
      syncAssetsForItems: async () => [],
      syncVaultSnapshot: async (snapshot) => {
        started.resolve(clone(snapshot));
        await network.promise;
        return { success: true, pushed: 0, pulled: 0, deleted: 0, snapshot: clone(snapshot) };
      },
    },
    '@/lib/syncAccount': {
      recordPendingDeletion: (collection, recordId) => ({ collection, recordId, deletedAt: new Date().toISOString() }),
    },
  });
  return { storage, disk, pushes, started, network, api, setBeforeSave: (fn) => { beforeSave = fn; } };
}

test('a sync begun before reordering cannot restore the old sidebar order', async () => {
  const h = harness();
  const syncing = h.storage.syncVaultNow();
  await h.started.promise;
  const next = moveSidebarEntry(await h.storage.loadFolders(), await h.storage.loadPages(), 'page:random', null, null);
  await Promise.all([h.storage.saveFolders(next.folders), h.storage.savePages(next.pages)]);
  h.network.resolve();
  const result = await syncing;
  assert.deepEqual(ids(result.snapshot), ['folder:a', 'folder:b', 'page:random']);
  assert.deepEqual(ids(h.disk), ids(result.snapshot));
  assert.ok(h.pushes.find((push) => push.collection === 'pages').records[0].sidebarOrder === 2);
  const reload = { folders: await h.storage.loadFolders(), pages: await h.storage.loadPages() };
  assert.deepEqual(ids(reload), ids(result.snapshot));
});

test('creations, moves, renames and deletions during sync survive its final commit', async () => {
  const h = harness();
  const syncing = h.storage.syncVaultNow();
  await h.started.promise;
  const folders = await h.storage.loadFolders();
  const pages = await h.storage.loadPages();
  await h.storage.saveFolders([{ ...folders[0], name: 'Renamed' }]);
  await h.storage.savePages([{ ...pages[0], folderId: 'a' }, { ...page('new', 0), createdAt: new Date(createdAt) }]);
  h.network.resolve();
  await syncing;
  assert.equal(h.disk.folders.length, 1);
  assert.equal(h.disk.folders[0].name, 'Renamed');
  assert.equal(h.disk.pages.find((entry) => entry.id === 'random').folderId, 'a');
  assert.ok(h.disk.pages.some((entry) => entry.id === 'new'));
});

test('realtime commits and reloads wait for pending sidebar writes', async () => {
  const h = harness();
  const blocked = deferred(), writing = deferred();
  h.setBeforeSave(async (collection) => {
    if (collection === 'folders') { writing.resolve(); await blocked.promise; }
  });
  const folders = await h.storage.loadFolders();
  const pages = await h.storage.loadPages();
  const next = moveSidebarEntry(folders, pages, 'page:random', null, null);
  const saving = Promise.all([h.storage.saveFolders(next.folders), h.storage.savePages(next.pages)]);
  await writing.promise;
  let loaded = false;
  const reload = h.storage.loadPages().then((records) => { loaded = true; return records; });
  const applying = h.storage.applyRemoteVaultRecords([
    { collection: 'pages', record_id: 'random', payload: page('random', 1), updated_at: createdAt, deleted_at: null },
    { collection: 'folders', record_id: 'remote', payload: folder('remote', 3), updated_at: createdAt, deleted_at: null },
  ]);
  await Promise.resolve();
  assert.equal(loaded, false);
  blocked.resolve();
  await saving;
  await applying;
  assert.equal((await reload)[0].sidebarOrder, 2);
  assert.deepEqual(ids(h.disk), ['folder:a', 'folder:b', 'page:random', 'folder:remote']);
});

test('sync recovers folder positions stripped by an older desktop loader at equal timestamps', () => {
  const folders = [folder('a', 0), folder('b', 1)];
  const local = folders.map(({ sidebarOrder, ...record }) => record);
  const remote = folders.map((record) => ({
    collection: 'folders', record_id: record.id, payload: record,
    updated_at: createdAt.replace('Z', '+00:00'), deleted_at: null,
  }));
  const result = mergeCollectionRecords('folders', local, remote);
  assert.equal(result.pulled, 2);
  assert.deepEqual(ids({ folders: result.records, pages: [page('random', 2)] }), ['folder:a', 'folder:b', 'page:random']);
  // Existing local positions and newer edits must still win.
  assert.equal(mergeCollectionRecords('folders', [folder('a', 5)], remote).records[0].sidebarOrder, 5);
  assert.equal(mergeCollectionRecords('folders', [{ ...local[0], updatedAt: '2026-10-17T13:00:00Z' }], remote).records[0].sidebarOrder, undefined);
});
