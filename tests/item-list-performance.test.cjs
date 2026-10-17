const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { Virtualizer } = require('@tanstack/react-virtual');

function harness() {
  let offset = 0, virtualizer;
  const Card = () => null;
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  const mocks = {
    react: { memo: (component) => component, useCallback: (fn) => fn },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    './ItemCard': { ItemCard: Card },
    '@/styles/modules/ItemList.module.css': { __esModule: true, default: {} },
    '@tanstack/react-virtual': { useVirtualizer(options) {
      const config = { ...options, initialRect: { width: 900, height: 600 },
        initialOffset: offset, observeElementRect() {}, observeElementOffset() {}, scrollToFn() {} };
      if (!virtualizer) virtualizer = new Virtualizer(config);
      else virtualizer.setOptions(config);
      virtualizer.scrollOffset = offset;
      return virtualizer;
    } },
  };
  const source = ts.transpileModule(fs.readFileSync('apps/web/src/components/items/ItemList.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, { exports, require: (name) => {
    assert.ok(name in mocks, `Unexpected import: ${name}`); return mocks[name];
  } });
  return {
    render(items, top = 0, props = {}) {
      offset = top;
      return exports.ItemList({ items, scrollRef: { current: null }, ...props });
    },
    get virtualizer() { return virtualizer; },
  };
}
const items = Array.from({ length: 10_000 }, (_, i) => ({
  id: `item-${i}`, type: 'note', content: `Note ${i}`, tags: [], createdAt: new Date(0),
}));
const rows = (tree) => tree.props.children;

test('Recent with 10,000 items mounts only nearby cards at the start, middle, and end', () => {
  const h = harness();
  for (const top of [0, 420_000, 839_000]) {
    const tree = h.render(items, top);
    assert.ok(rows(tree).length > 0 && rows(tree).length < 30);
    assert.ok(tree.props.style.height > 800_000);
    if (top === 0) assert.equal(rows(tree)[0].props.children.props.item.id, 'item-0');
    if (top === 420_000) assert.ok(rows(tree)[0].props['data-index'] > 4_900);
    if (top === 839_000) assert.equal(rows(tree).at(-1).props.children.props.item.id, 'item-9999');
  }
});

test('tab filtering and empty views retain measured heights by item ID and preserve card actions', () => {
  const h = harness();
  const edit = () => {}, remove = () => {};
  let tree = h.render(items, 420_000, { onEdit: edit, onDelete: remove });
  const originalHeight = tree.props.style.height;
  h.virtualizer.resizeItem(0, 250);
  tree = h.render(items, 420_000);
  const measuredHeight = tree.props.style.height;
  const visibleId = rows(tree)[0].props.children.props.item.id;
  assert.equal(measuredHeight - originalHeight, 170);
  h.render([], 0);
  h.render([items[0]], 0);
  tree = h.render(items, 420_000, { onEdit: edit, onDelete: remove });
  assert.equal(tree.props.style.height, measuredHeight);
  assert.equal(rows(tree)[0].props.children.props.item.id, visibleId);
  assert.equal(rows(tree)[0].props.children.props.onEdit, edit);
  assert.equal(rows(tree)[0].props.children.props.onDelete, remove);
  tree = h.render(items.slice(1), 0);
  assert.equal(rows(tree)[0].props.children.props.item.id, 'item-1');
  assert.ok(rows(tree).length < 30);
});
