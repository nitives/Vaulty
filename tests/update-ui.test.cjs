const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, mocks, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, { exports, ...globals, require(name) {
    if (name in mocks) return mocks[name]; throw new Error(`Unexpected import ${name}`);
  } }, { filename: file });
  return exports;
}
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const tick = () => new Promise(setImmediate);

test('ready button is absent while downloading, installs once clicked, and explains manual macOS updates', () => {
  let status = { state: 'downloading' }, installs = 0, retries = 0;
  const { UpdateButton } = load('apps/web/src/components/layout/UpdateButton.tsx', {
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    '@/hooks/useUpdates': { useUpdates: () => ({ status, install: () => { installs++; }, check: () => { retries++; } }) },
  });
  assert.equal(UpdateButton(), null);
  status = { state: 'downloaded', availableVersion: '1.1.0' };
  let button = UpdateButton();
  assert.equal(button.props.children, 'Update Available');
  button.props.onClick(); assert.equal(installs, 1);
  assert.match(button.props.title, /Restart/);
  status = { state: 'installing' };
  assert.equal(UpdateButton().props.disabled, true);
  status = { state: 'update-available', manualInstall: true };
  button = UpdateButton();
  assert.equal(button.props.children, 'Update Available');
  assert.match(button.props.title, /Download/);
  status = { state: 'error', availableVersion: '1.1.0', message: 'Offline' };
  button = UpdateButton(); button.props.onClick(); assert.equal(retries, 1);
  assert.equal(button.props.title, 'Offline');
});

test('live ready state beats stale startup snapshots; repeated clicks and rejected IPC calls are handled', async () => {
  let index = 0; const hooks = [], effects = [], listeners = new Set();
  let installs = 0, unsubscribeCalls = 0;
  const snapshot = deferred(), installation = deferred();
  const api = {
    onUpdateStatus(fn) { listeners.add(fn); return () => { listeners.delete(fn); unsubscribeCalls++; }; },
    getUpdateStatus: () => snapshot.promise,
    installUpdate: () => { installs++; return installation.promise; },
    checkForUpdates: async () => { throw new Error('IPC unavailable'); },
  };
  const react = {
    useState(initial) { const i = index++; hooks[i] ??= { value: initial }; return [hooks[i].value, (next) => { hooks[i].value = typeof next === 'function' ? next(hooks[i].value) : next; }]; },
    useRef(initial) { const i = index++; return hooks[i] ??= { current: initial }; },
    useCallback(fn) { index++; return fn; },
    useEffect(fn) { const i = index++; if (!hooks[i]) { hooks[i] = true; effects.push(fn); } },
  };
  const window = new EventTarget();
  const { useUpdates } = load('apps/web/src/hooks/useUpdates.ts', { react, '@/lib/electron': { getElectronAPI: () => api } }, { window });
  const render = () => { index = 0; return useUpdates(); };
  render(); const cleanup = effects[0]();
  for (const listener of listeners) listener({ state: 'downloaded', availableVersion: '1.1.0' });
  snapshot.resolve({ state: 'idle' }); await tick();
  assert.equal(render().status.state, 'downloaded');
  const first = render().install(); const second = render().install();
  assert.equal(installs, 1);
  assert.equal(render().actionBusy, true);
  installation.resolve({ ok: true }); await Promise.all([first, second]);
  assert.equal(render().actionBusy, false);
  await render().check();
  assert.equal(render().status.state, 'error');
  assert.match(render().status.message, /reach the updater/);
  cleanup(); assert.equal(unsubscribeCalls, 1);
  assert.equal(listeners.size, 0);
});
