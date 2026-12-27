const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const exportsObject = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('apps/web/src/lib/boards.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: exportsObject });
const { getBoardPreferences, getBoardPageIds, filterBoardItems, addBoardSource, getFolderPath } = exportsObject;
const folder = (id, parentFolderId = null) => ({ id, name: id, parentFolderId });
const page = (id, folderId = null) => ({ id, name: id, folderId });
const item = (id, pageId) => ({ id, pageId });
const folders = [folder('project'), folder('references', 'project'), folder('archive', 'references'), folder('other')];
const pages = [page('ideas', 'project'), page('images', 'references'), page('old', 'archive'), page('recipes'), page('elsewhere', 'other')];
const items = [...pages.map(p => item(p.id, p.id)), item('unfiled')];
const ids = (values) => Array.from(values, value => value.id);

test('a board includes selected pages and all nested folder pages without duplicating items', () => {
  const preferences = getBoardPreferences({ sourceMode: 'selected', folderIds: ['project'], pageIds: ['images', 'recipes'] });
  assert.deepEqual(ids(filterBoardItems(items, preferences, pages, folders)), ['ideas', 'images', 'old', 'recipes']);
  assert.equal(new Set(ids(filterBoardItems(items, preferences, pages, folders))).size, 4);
  assert.equal(items.length, 6);
});

test('folder membership follows newly created and moved pages', () => {
  const preferences = getBoardPreferences({ sourceMode: 'selected', folderIds: ['project'] });
  const currentPages = [...pages.filter(p => p.id !== 'ideas'), page('ideas', 'other'), page('new', 'archive')];
  assert.deepEqual(ids(filterBoardItems([...items, item('new', 'new')], preferences, currentPages, folders)), ['images', 'old', 'new']);
});

test('empty and deleted selections never silently broaden a board to the entire library', () => {
  for (const selection of [{}, { pageIds: ['deleted'] }, { folderIds: ['deleted'] }]) {
    const preferences = getBoardPreferences({ ...selection, sourceMode: 'selected' });
    assert.deepEqual(ids(filterBoardItems([...items, item('orphan', 'orphan')], preferences, [...pages, page('orphan', 'deleted')], folders)), []);
  }
  assert.equal(filterBoardItems(items, getBoardPreferences(), pages, folders), items);
});

test('sidebar additions persist and combine page and folder sources', () => {
  let preferences = getBoardPreferences();
  preferences = addBoardSource(preferences, 'folder', 'project');
  preferences = addBoardSource(preferences, 'page', 'recipes');
  preferences = addBoardSource(preferences, 'page', 'recipes');
  const restored = getBoardPreferences(JSON.parse(JSON.stringify(preferences)));
  assert.equal(restored.sourceMode, 'selected');
  assert.equal(restored.pageIds.length, 1);
  assert.deepEqual(ids(filterBoardItems(items, restored, pages, folders)), ['ideas', 'images', 'old', 'recipes']);
});

test('malformed preferences and cyclic folders cannot break board loading or source paths', () => {
  const preferences = getBoardPreferences({ layout: 'unknown', sourceMode: 'selected', pageIds: [null, 'recipes', 'recipes', 1], folderIds: 'project' });
  assert.equal('layout' in preferences, false);
  assert.deepEqual(Array.from(preferences.pageIds), ['recipes']);
  assert.equal(preferences.folderIds.length, 0);
  const cycles = [folder('a', 'b'), folder('b', 'a')];
  assert.equal(getBoardPageIds(getBoardPreferences({ folderIds: ['a'] }), [page('inside', 'b')], cycles).has('inside'), true);
  assert.equal(getFolderPath('a', cycles), 'b / a');
});
