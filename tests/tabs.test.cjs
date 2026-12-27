const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, mocks = {}, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, { exports, console, ...globals, require(name) {
    if (name in mocks) return mocks[name]; throw new Error(`Unexpected import: ${name}`);
  } }, { filename: file });
  return exports;
}
const tabs = load('apps/web/src/lib/tabs.ts');
const shortcuts = load('apps/desktop/lib/tab-shortcuts.ts');

test('Boards restores as an independent tab and survives page reconciliation', () => {
  let state = tabs.initialTabs();
  state = tabs.tabsReducer(state, { type: 'filter', id: state.activeId, value: 'boards' });
  state = tabs.tabsReducer(state, { type: 'add', id: 'home' });
  state = tabs.tabsReducer(state, { type: 'pages', ids: [] });
  state = tabs.parseTabSession(JSON.stringify(state));
  assert.ok(state);
  assert.equal(tabs.tabTitle(state.tabs[0]), 'Boards');
  assert.equal(state.tabs[0].view.activeFilter, 'boards');
  assert.equal(state.tabs[1].view.activeFilter, 'all');
});

test('tabs preserve independent filters, searches, tags and search visibility while sharing the library view', () => {
  let state = tabs.initialTabs();
  const edit = (type, value) => { state = tabs.tabsReducer(state, { type, id: state.activeId, value }); };
  edit('filter', 'images'); edit('query', 'beach'); edit('tag', 'travel'); edit('search-visible', true);
  state = tabs.tabsReducer(state, { type: 'add', id: 'second' });
  assert.equal(state.tabs[1].view.activeFilter, 'all');
  assert.equal(state.tabs[1].view.searchQuery, '');
  assert.equal(state.tabs[1].view.activeTagFilter, null);
  assert.equal(state.tabs[1].view.searchVisible, false);
  edit('filter', 'notes'); edit('query', 'recipe');
  state = tabs.tabsReducer(state, { type: 'activate', id: 'initial' });
  assert.equal(state.tabs[0].view.activeFilter, 'images');
  assert.equal(state.tabs[0].view.searchQuery, 'beach');
  assert.equal(state.tabs[0].view.activeTagFilter, 'travel');
  assert.equal(state.tabs[0].view.searchVisible, true);
  assert.equal(tabs.tabTitle(state.tabs[0]), 'Search: beach');
  assert.equal(state.tabs[1].view.searchQuery, 'recipe');
});

test('closing adjacent/inactive/last tabs never leaves an invalid selection or closes the app', () => {
  let state = tabs.initialTabs();
  state = tabs.tabsReducer(state, { type: 'add', id: 'two' });
  state = tabs.tabsReducer(state, { type: 'add', id: 'three' });
  state = tabs.tabsReducer(state, { type: 'close', id: 'initial', replacementId: 'unused' });
  assert.equal(state.activeId, 'three');
  state = tabs.tabsReducer(state, { type: 'close', id: 'three', replacementId: 'unused' });
  assert.equal(state.activeId, 'two');
  state = tabs.tabsReducer(state, { type: 'filter', id: 'two', value: 'notes' });
  state = tabs.tabsReducer(state, { type: 'close', id: 'two', replacementId: 'fresh' });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.activeId, 'fresh');
  assert.equal(tabs.tabTitle(state.tabs[0]), 'Recent');
  assert.equal(state.tabs[0].view.activeFilter, 'all');
});

test('cycling wraps in both directions, page titles follow renames and deleted pages recover in inactive tabs', () => {
  let state = tabs.initialTabs();
  state = tabs.tabsReducer(state, { type: 'filter', id: 'initial', value: 'page:recipes' });
  state = tabs.tabsReducer(state, { type: 'add', id: 'two' });
  assert.equal(tabs.adjacentTab(state.tabs, 'two', 1), 'initial');
  assert.equal(tabs.adjacentTab(state.tabs, 'initial', -1), 'two');
  assert.equal(tabs.tabTitle(state.tabs[0], { recipes: 'Recipes' }), 'Recipes');
  assert.equal(tabs.tabTitle(state.tabs[0], { recipes: 'Cooking' }), 'Cooking');
  state = tabs.tabsReducer(state, { type: 'pages', ids: [] });
  assert.equal(state.tabs[0].view.activeFilter, 'all');
  assert.equal(tabs.tabTitle(state.tabs[0]), 'Recent');
  assert.equal(state.activeId, 'two');
});

test('session restoration rejects malformed/duplicate tabs and recovers a missing active selection', () => {
  const state = tabs.initialTabs();
  assert.equal(tabs.parseTabSession('broken'), null);
  assert.equal(tabs.parseTabSession(JSON.stringify({ tabs: [] })), null);
  assert.equal(tabs.parseTabSession(JSON.stringify({ tabs: [state.tabs[0], state.tabs[0]], activeId: 'initial' })), null);
  assert.equal(tabs.parseTabSession(JSON.stringify({ tabs: [{ ...state.tabs[0], view: { ...state.tabs[0].view, activeFilter: 'invalid' } }], activeId: 'initial' })), null);
  assert.equal(tabs.parseTabSession(JSON.stringify({ ...state, activeId: 'missing' })).activeId, 'initial');
});

test('Electron shortcuts protect Ctrl+W and switch tabs on Ctrl+Tab without hijacking unrelated shortcuts', () => {
  const key = (extra) => ({ type: 'keyDown', key: 'Tab', control: true, meta: false, alt: false, shift: false, ...extra });
  assert.equal(shortcuts.getTabShortcut(key({})), 'next');
  assert.equal(shortcuts.getTabShortcut(key({ shift: true })), 'previous');
  assert.equal(shortcuts.getTabShortcut(key({ key: 'Control', type: 'keyUp', control: false })), null);
  assert.equal(shortcuts.getTabShortcut(key({ key: 'Escape', control: false })), null);
  assert.equal(shortcuts.getTabShortcut(key({ key: 'w' })), 'close');
  assert.equal(shortcuts.getTabShortcut(key({ key: 't', control: false, meta: true })), 'new');
  assert.equal(shortcuts.getTabShortcut(key({ key: 'w', shift: true })), null);
  assert.equal(shortcuts.getTabShortcut(key({ key: 't', control: false })), null);
});

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of [].concat(node.props?.children ?? [])) {
    if (Array.isArray(child)) { for (const entry of child) { const result = find(entry, predicate); if (result) return result; } }
    else { const result = find(child, predicate); if (result) return result; }
  }
  return null;
}

test('Ctrl+Tab switches immediately in order without a popup and cleans IPC listeners', () => {
  let cursor = 0, selected = [], added = 0, closed = [], ipc;
  const hooks = [], effects = [], window = new EventTarget();
  const same = (a, b) => a && b.every((value, i) => Object.is(value, a[i]));
  const react = {
    useState(initial) { const i = cursor++; hooks[i] ??= { value: initial }; return [hooks[i].value, (next) => { hooks[i].value = typeof next === 'function' ? next(hooks[i].value) : next; }]; },
    useRef(value) { const i = cursor++; return hooks[i] ??= { current: value }; },
    useCallback(fn, deps) { const i = cursor++; if (!same(hooks[i]?.deps, deps)) hooks[i] = { deps, fn }; return hooks[i].fn; },
    useEffect(fn, deps) { const i = cursor++; if (!same(hooks[i]?.deps, deps)) { const prior = hooks[i]; hooks[i] = { deps }; effects.push(() => { prior?.cleanup?.(); hooks[i].cleanup = fn(); }); } },
  };
  const jsx = (type, props) => ({ type, props });
  const props = { tabs: [tabs.createTab('one'), tabs.createTab('two'), tabs.createTab('three')], activeId: 'one', pageNames: {}, onSelect: (id) => { selected.push(id); props.activeId = id; }, onAdd: () => added++, onClose: (id) => closed.push(id) };
  const { TitlebarTabs } = load('apps/web/src/components/layout/TitlebarTabs.tsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-dom': { createPortal: (node) => node },
    clsx: (...values) => values.filter(Boolean).join(' '),
    '@bradleyhodges/sfsymbols-react': () => null, '@bradleyhodges/sfsymbols': {}, '@/lib/tabs': tabs,
    '@/styles/modules/TitlebarTabs.module.css': { __esModule: true, default: {} },
    '@/lib/electron': { getElectronAPI: () => ({ onTabShortcut(fn) { ipc = fn; return () => { ipc = null; }; } }) },
  }, { window, document: { body: {} }, requestAnimationFrame: (fn) => { fn(); return 1; }, CSS: { escape: (s) => s } });
  const render = () => { cursor = 0; const node = TitlebarTabs(props); for (const effect of effects.splice(0)) effect(); return node; };
  const event = (type, key, extras = {}) => { const e = new Event(type, { cancelable: true }); Object.assign(e, { key, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...extras }); window.dispatchEvent(e); return e; };
  render();
  assert.equal(event('keydown', 'Tab', { ctrlKey: true }).defaultPrevented, true);
  assert.deepEqual(selected, ['two']);
  assert.equal(find(render(), (n) => n.props?.role === 'listbox'), null);
  event('keydown', 'Tab', { ctrlKey: true }); render();
  assert.deepEqual(selected, ['two', 'three']);
  event('keydown', 'Tab', { ctrlKey: true }); render();
  assert.equal(props.activeId, 'one');
  event('keydown', 'Tab', { ctrlKey: true, shiftKey: true }); render();
  assert.equal(props.activeId, 'three');
  event('keyup', 'Control'); event('keydown', 'Escape'); window.dispatchEvent(new Event('blur')); render();
  assert.deepEqual(selected, ['two', 'three', 'one', 'three']);
  ipc('next'); render();
  assert.equal(props.activeId, 'one');
  ipc('previous'); render();
  assert.equal(props.activeId, 'three');
  assert.equal(find(render(), (n) => n.props?.role === 'listbox'), null);
  ipc('new'); render(); assert.equal(added, 1);
  ipc('close'); render(); assert.deepEqual(closed, ['three']);
  for (const hook of hooks) hook?.cleanup?.();
  assert.equal(ipc, null);
});
