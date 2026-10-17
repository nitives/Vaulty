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

test('top mode and search results remain at the top after measurement', () => {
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
