const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function harness() {
  const frames = new Map();
  let nextFrame = 0, unmount;
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync('apps/web/src/hooks/useScrollRestoration.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, {
    exports,
    require: () => ({
      useCallback: (fn) => fn,
      useRef: (value) => ({ current: value }),
      useLayoutEffect: (effect) => { unmount = effect(); },
    }),
    requestAnimationFrame: (callback) => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: (frame) => frames.delete(frame),
  });
  const el = { scrollTop: 0, scrollHeight: 600, clientHeight: 600 };
  const ref = { current: el };
  const restore = exports.useScrollRestoration(ref, (top) => {
    el.scrollTop = Math.min(Math.max(top, 0), el.scrollHeight - el.clientHeight);
  });
  return {
    el, ref, restore,
    flush() {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback());
    },
    unmount: () => unmount(),
    get pending() { return frames.size; },
  };
}

const bottom = (el) => el.scrollHeight - el.clientHeight;

test('returning to a view reaches the bottom after its virtualized list mounts', () => {
  const h = harness();
  h.restore(bottom);
  assert.equal(h.el.scrollTop, 0);
  // Home starts with Feeds' short height, then measures its long list.
  h.el.scrollHeight = 12_000;
  h.flush();
  assert.equal(h.el.scrollTop, 11_400);
});

test('a tab restoration supersedes a section reset and preserves its saved position', () => {
  const h = harness();
  h.el.scrollHeight = 12_000;
  const cleanupSection = h.restore(bottom);
  h.restore(() => 2_400);
  cleanupSection();
  assert.equal(h.pending, 1);
  h.flush();
  assert.equal(h.el.scrollTop, 2_400);
});

test('top mode remains at the top after measurement', () => {
  const h = harness();
  h.el.scrollHeight = 12_000;
  h.el.scrollTop = 8_000;
  h.restore(() => 0);
  h.el.scrollHeight = 15_000;
  h.flush();
  assert.equal(h.el.scrollTop, 0);
});

test('switching away or unmounting cancels a pending restoration', () => {
  const h = harness();
  const cleanup = h.restore(bottom);
  cleanup();
  assert.equal(h.pending, 0);
  h.restore(bottom);
  h.unmount();
  assert.equal(h.pending, 0);
  h.ref.current = null;
  h.flush();
});

// Run Home's actual effects so a search reset cannot silently override the input
// position, a delayed virtual-list measurement, or a saved tab position.
function pageHarness(position = 'bottom') {
  const hooks = [], layout = [], effects = [], frames = new Map(), observers = new Set();
  let cursor = 0, serial = 0, tree;
  const view = {
    activeFilter: 'all', searchQuery: '', items: [], displayItems: [], isLoading: false,
    setItemToDelete() {}, setItemToMove() {},
  };
  const settings = { inputBarPosition: position };
  const el = { scrollTop: 0, scrollHeight: 12_000, clientHeight: 600, lastElementChild: {} };
  const same = (a, b) => a && b.every((value, i) => Object.is(value, a[i]));
  const effect = (queue) => (fn, deps) => {
    const index = cursor++;
    if (!same(hooks[index]?.deps, deps)) {
      queue.push({ index, fn, cleanup: hooks[index]?.cleanup });
      hooks[index] = { deps };
    }
  };
  const react = {
    useState(initial) {
      const index = cursor++;
      hooks[index] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [hooks[index].value, (value) => { hooks[index].value = typeof value === 'function' ? value(hooks[index].value) : value; }];
    },
    useRef(value) { return hooks[cursor++] ??= { current: value }; },
    useCallback(fn, deps) {
      const index = cursor++;
      if (!same(hooks[index]?.deps, deps)) hooks[index] = { deps, fn };
      return hooks[index].fn;
    },
    useMemo(fn, deps) { return react.useCallback(fn, deps)(); },
    useEffect: effect(effects), useLayoutEffect: effect(layout),
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
  const jsx = (type, props) => ({ type, props });
  const globals = {
    window: new EventTarget(),
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { observers.add(this); }
      disconnect() { observers.delete(this); }
    },
  };
  const tabs = {
    activeId: 'one', active: { view: { searchVisible: true } }, controls: {},
    tabs: ['one', 'two'].map(id => ({ id, view: { activeFilter: 'all' } })),
    activate(id) { tabs.activeId = id; },
  };
  const mocks = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'motion/react': { motion: { div: 'div', button: 'button' }, AnimatePresence: 'AnimatePresence' },
    clsx: (...values) => values.filter(Boolean).join(' '),
    '@/components': Object.fromEntries(['Sidebar', 'InputBar', 'ItemList', 'Feed', 'Titlebar', 'SettingsScreen', 'ConfirmModal', 'MoveModal', 'FloatingSearchBar'].map(name => [name, name])),
    '@/lib/settings': { useSettings: () => ({ settings }) },
    '@/hooks/useThemeClasses': { useThemeClasses() {} },
    '@/hooks/useItems': { useItems: () => view },
    '@/hooks/useVaultTabs': { useVaultTabs: () => tabs },
    '@/hooks/useFeed': { useFeed: () => ({ feedItems: [] }) },
    '@bradleyhodges/sfsymbols-react': () => null, '@bradleyhodges/sfsymbols': {},
    '@/components/layout/TagFilter': {}, '@/components/ui/ProgressiveBlur': {},
    '@/components/sidebar/SidebarCornerShape': {},
  };
  function load(file) {
    const exports = {};
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    vm.runInNewContext(source, { exports, ...globals, setTimeout, clearTimeout, require: (name) => {
      assert.ok(name in mocks, `Unexpected import: ${name}`); return mocks[name];
    } });
    return exports;
  }
  mocks['@/hooks/useScrollRestoration'] = load('apps/web/src/hooks/useScrollRestoration.ts');
  const Home = load('apps/web/src/app/page.tsx').default;
  function find(node, predicate) {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [].concat(node.props?.children ?? []).flat()) {
      const found = find(child, predicate);
      if (found) return found;
    }
  }
  function commit(queue) {
    const pending = queue.splice(0);
    pending.forEach(entry => entry.cleanup?.());
    pending.forEach(entry => { hooks[entry.index].cleanup = entry.fn(); });
  }
  return {
    el, view, settings,
    render(query = view.searchQuery) {
      view.searchQuery = query;
      cursor = 0;
      tree = Home();
      find(tree, node => node.props?.className?.includes?.('content-area')).props.ref.current = el;
      commit(layout);
      commit(effects);
    },
    flush() { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn()); },
    resize(height) { el.scrollHeight = height; [...observers].forEach(observer => observer.callback()); },
    scroll(top) {
      el.scrollTop = top;
      find(tree, node => node.props?.onScroll).props.onScroll();
    },
    selectTab(id) { find(tree, node => node.type === 'Titlebar').props.tabControls.onSelect(id); },
  };
}

test('Recent search stays at the bottom through typing, delayed results, and clearing', () => {
  const h = pageHarness();
  h.render();
  h.scroll(2_000);
  h.render('cat');
  assert.equal(h.el.scrollTop, 11_400);
  h.el.scrollHeight = 4_000; // virtual list measures the filtered results
  h.flush();
  assert.equal(h.el.scrollTop, 3_400);
  h.resize(6_000); // visual/OCR matches arrive after the text results
  assert.equal(h.el.scrollTop, 5_400);
  h.scroll(1_000);
  h.resize(7_000);
  assert.equal(h.el.scrollTop, 1_000); // browsing results must not be interrupted
  h.render('cats'); h.flush();
  assert.equal(h.el.scrollTop, 6_400);
  h.render('');
  h.el.scrollHeight = 12_000;
  h.flush();
  assert.equal(h.el.scrollTop, 11_400);
});

test('top-positioned search stays at the top and tab switches preserve saved search scroll', () => {
  const top = pageHarness('top');
  top.render(); top.scroll(4_000);
  top.render('cat'); top.flush();
  assert.equal(top.el.scrollTop, 0);

  const h = pageHarness();
  h.render('cat'); h.flush(); h.scroll(2_400);
  h.selectTab('two'); h.render('dog'); h.flush();
  assert.equal(h.el.scrollTop, 11_400);
  h.scroll(1_800);
  h.selectTab('one'); h.render('cat'); h.flush();
  assert.equal(h.el.scrollTop, 2_400);
  h.selectTab('two'); h.render('dog'); h.flush();
  assert.equal(h.el.scrollTop, 1_800);
});

test('Boards starts at the top and does not pin to the bottom when cards grow', () => {
  const h = pageHarness('bottom');
  h.render(); h.flush();
  assert.equal(h.el.scrollTop, 11_400);
  h.view.activeFilter = 'boards';
  h.render(); h.flush();
  assert.equal(h.el.scrollTop, 0);
  h.scroll(400);
  h.resize(15_000);
  assert.equal(h.el.scrollTop, 400);
  h.render('workspace'); h.flush();
  assert.equal(h.el.scrollTop, 0);
  h.view.activeFilter = 'all';
  h.render(); h.flush();
  assert.equal(h.el.scrollTop, 14_400);
});
