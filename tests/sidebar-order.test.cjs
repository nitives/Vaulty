const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, mocks = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, { exports, console, Date, require(name) {
    if (name in mocks) return mocks[name];
    throw new Error(`Unexpected import: ${name}`);
  } });
  return exports;
}
const { getSidebarEntries, moveSidebarEntry } = load('apps/web/src/lib/sidebar-order.ts');
const createdAt = new Date('2026-10-17T12:00:00Z');
const folder = (id, parentFolderId = null) => ({ id, name: id, parentFolderId, createdAt });
const page = (id, folderId = null) => ({ id, name: id, folderId, createdAt });
const ids = (state, parent = null) => Array.from(getSidebarEntries(state.folders, state.pages, parent), entry => entry.id);

test('Random can sit between folders, below all folders, and back above them after reload', () => {
  let state = { folders: [folder('a'), folder('b')], pages: [page('random')] };
  assert.deepEqual(ids(state), ['page:random', 'folder:a', 'folder:b']);
  state = moveSidebarEntry(state.folders, state.pages, 'page:random', null, 'folder:b');
  assert.deepEqual(ids(state), ['folder:a', 'page:random', 'folder:b']);
  assert.equal(state.pages[0].folderId, null);
  state = JSON.parse(JSON.stringify(state));
  // Record sync can return each collection in a different array order.
  state.folders.reverse();
  assert.deepEqual(ids(state), ['folder:a', 'page:random', 'folder:b']);
  state = moveSidebarEntry(state.folders, state.pages, 'page:random', null, null);
  assert.deepEqual(ids(state), ['folder:a', 'folder:b', 'page:random']);
  state = moveSidebarEntry(state.folders, state.pages, 'page:random', null, 'folder:a');
  assert.deepEqual(ids(state), ['page:random', 'folder:a', 'folder:b']);
});

test('pages move into folders, between nested folders, across folders, and back to the root', () => {
  let state = { folders: [folder('a'), folder('b'), folder('child', 'a')], pages: [page('random'), page('existing', 'a')] };
  const originalChild = state.folders[2];
  state = moveSidebarEntry(state.folders, state.pages, 'page:random', 'a', 'folder:child');
  assert.deepEqual(ids(state, 'a'), ['page:random', 'folder:child', 'page:existing']);
  assert.equal(state.pages[0].folderId, 'a');
  state = moveSidebarEntry(state.folders, state.pages, 'page:random', 'b', null);
  assert.deepEqual(ids(state, 'b'), ['page:random']);
  assert.deepEqual(ids(state, 'a'), ['folder:child', 'page:existing']);
  assert.equal(state.folders[2].parentFolderId, originalChild.parentFolderId);
  state = moveSidebarEntry(state.folders, state.pages, 'page:random', null, 'folder:b');
  assert.deepEqual(ids(state), ['folder:a', 'page:random', 'folder:b']);
  assert.equal(state.pages[0].folderId, null);
});

test('folder reordering shares page positions and leaves descendants intact', () => {
  let state = { folders: [folder('a'), folder('b'), folder('nested', 'a')], pages: [page('random'), page('inside', 'a')] };
  const nested = state.folders[2];
  const inside = state.pages[1];
  state = moveSidebarEntry(state.folders, state.pages, 'folder:b', null, 'page:random');
  assert.deepEqual(ids(state), ['folder:b', 'page:random', 'folder:a']);
  assert.equal(state.folders[2], nested);
  assert.equal(state.pages[1], inside);
});

test('new entries append after mixed siblings, even after a sibling was deleted', () => {
  let state = { folders: [folder('a'), folder('b')], pages: [page('random')] };
  state = moveSidebarEntry(state.folders, state.pages, 'page:random', null, 'folder:b');
  state.folders = state.folders.filter(entry => entry.id !== 'a');
  state = moveSidebarEntry(state.folders, [...state.pages, page('new')], 'page:new', null, null);
  assert.deepEqual(ids(state), ['page:random', 'folder:b', 'page:new']);
  state = moveSidebarEntry([...state.folders, folder('new-folder')], state.pages, 'folder:new-folder', null, null);
  assert.deepEqual(ids(state), ['page:random', 'folder:b', 'page:new', 'folder:new-folder']);
});

test('invalid destinations and folder cycles leave the tree untouched', () => {
  const state = { folders: [folder('a'), folder('child', 'a')], pages: [page('random')] };
  for (const [active, parent, before] of [
    ['folder:a', 'child', null], ['folder:a', 'a', null],
    ['page:random', 'missing', null], ['page:random', null, 'page:missing'],
    ['page:missing', null, null], ['page:random', null, 'page:random'],
  ]) {
    const next = moveSidebarEntry(state.folders, state.pages, active, parent, before);
    assert.equal(next.folders, state.folders);
    assert.equal(next.pages, state.pages);
  }
});

test('desktop folder normalization preserves mixed sidebar order on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulty-sidebar-'));
  try {
    const paths = new Proxy({}, { get(_target, name) { return () => path.join(dir, name === 'getFoldersFilePath' ? 'folders.json' : name === 'getPagesFilePath' ? 'pages.json' : String(name)); } });
    const storage = load('apps/desktop/lib/storage.ts', {
      fs, path, './paths': paths,
      './json-file': require('../apps/desktop/dist/lib/json-file.js'),
    });
    const state = moveSidebarEntry([folder('a'), folder('b')], [page('random')], 'page:random', null, 'folder:b');
    const stored = JSON.parse(JSON.stringify(state));
    storage.saveFolders(stored.folders);
    storage.savePages(stored.pages);
    const restored = { folders: storage.loadFolders(), pages: storage.loadPages() };
    assert.deepEqual(ids(restored), ['folder:a', 'page:random', 'folder:b']);
    assert.deepEqual(ids({ folders: storage.loadFolders(), pages: storage.loadPages() }), ids(restored));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
