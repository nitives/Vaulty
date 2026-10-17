const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(filename, mocks, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, { exports, console, ...globals, require(name) {
    if (name in mocks) return mocks[name];
    // Child components are opaque: test the actual card, not its media widgets.
    return {};
  } });
  return exports;
}

function hooks() {
  const state = []; let index = 0; let effects = [];
  return {
    state,
    render(fn) { index = 0; effects = []; const result = fn(); return { result, effects }; },
    react: {
      useState(initial) {
        const i = index++;
        if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial;
        return [state[i], (next) => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
      },
      useCallback: (fn) => fn, useMemo: (fn) => fn(), useRef: () => ({ current: null }),
      useEffect: (fn) => { effects.push(fn); },
    },
  };
}

function itemHook(confirmBeforeDelete = true) {
  const h = hooks(); const deleted = [];
  const module = load('apps/web/src/hooks/useItems.ts', {
    react: h.react,
    '@/hooks/useImageSearch': { useImageSearch: () => ({ scores: new Map(), texts: new Map(), status: { busy: false }, retry() {} }) },
    '@/lib/settings': { useSettings: () => ({ settings: { confirmBeforeDelete } }) },
    '@/lib/storage': { deleteItem: async (id) => { deleted.push(id); } },
  });
  h.render(() => module.useItems());
  h.state[0] = [{ id: 'a' }, { id: 'b' }];
  return { render: () => h.render(() => module.useItems()).result, deleted };
}

test('quick delete bypasses confirmation without changing the normal delete preference', () => {
  const h = itemHook(true);
  h.render().handleDeleteItem('a');
  assert.equal(h.render().itemToDelete, 'a');
  assert.equal(h.deleted.length, 0);
  h.render().setItemToDelete(null);
  h.render().handleDeleteItem('a', { skipConfirmation: true });
  assert.equal(h.render().itemToDelete, null);
  assert.deepEqual(h.render().items.map((item) => item.id), ['b']);
  assert.deepEqual(h.deleted, ['a']);
  h.render().handleDeleteItem('b');
  assert.equal(h.render().itemToDelete, 'b');
  assert.deepEqual(h.deleted, ['a']);
});

test('normal deletion still honors a disabled confirmation preference', () => {
  const h = itemHook(false);
  h.render().handleDeleteItem('a');
  assert.equal(h.render().itemToDelete, null);
  assert.deepEqual(h.deleted, ['a']);
});

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of [].concat(node.props?.children ?? [])) {
    const match = find(child, predicate);
    if (match) return match;
  }
  return null;
}

test('hovered card reveals quick delete on Shift and clears it on release, blur, and pointer leave', () => {
  const h = hooks(); const deleted = [];
  const listeners = new Map();
  const events = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
  };
  const { ItemCard } = load('apps/web/src/components/items/ItemCard.tsx', {
    react: h.react,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    clsx: { default: (...args) => args.filter(Boolean).join(' ') },
    '@/lib/settings': { useSettings: () => ({ settings: {} }) },
    '@/lib/utils': { formatTimeShort: () => '' },
    '@/hooks/useResolvedMediaUrl': { useResolvedMediaUrl: () => null },
    '@/lib/markdown': { renderMarkdown: (content) => content },
  }, { window: events, document: { ...events, hidden: false } });
  const props = { item: { id: 'a', type: 'note', content: 'Hello', tags: [], createdAt: new Date() }, onDelete: (id, options) => deleted.push({ id, skip: options.skipConfirmation }) };
  const render = () => h.render(() => ItemCard(props));
  const quick = (tree) => find(tree, (node) => node.props?.['aria-label'] === 'Delete immediately');
  let { result: card } = render();
  assert.equal(quick(card), null);
  card.props.onPointerEnter({ shiftKey: false });
  const hovered = render();
  const cleanup = hovered.effects[0]();
  listeners.get('keydown')({ shiftKey: true });
  card = render().result;
  assert.ok(quick(card));
  quick(card).props.onClick({ shiftKey: true, stopPropagation() {} });
  assert.deepEqual(deleted, [{ id: 'a', skip: true }]);
  listeners.get('keyup')({ shiftKey: false });
  assert.equal(quick(render().result), null);
  listeners.get('keydown')({ shiftKey: true });
  listeners.get('blur')();
  assert.equal(quick(render().result), null);
  card.props.onPointerEnter({ shiftKey: true });
  assert.ok(quick(render().result));
  card.props.onPointerLeave();
  assert.equal(quick(render().result), null);
  cleanup();
  assert.equal(listeners.size, 0);
});
