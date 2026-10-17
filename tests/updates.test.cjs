const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const ts = require('typescript');

const tick = () => new Promise(setImmediate);
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function harness({ packaged = true, platform = 'win32' } = {}) {
  const updater = new EventEmitter(), native = new EventEmitter(), app = new EventEmitter(), power = new EventEmitter();
  app.isPackaged = packaged; app.getVersion = () => '1.0.5';
  const sent = [], installs = [], quitting = [], timers = [], opened = [];
  let checks = 0;
  updater.quitAndInstall = (...args) => installs.push(args);
  updater.checkForUpdates = async () => { checks++; updater.emit('update-not-available'); return { isUpdateAvailable: false, updateInfo: { version: '1.0.5' } }; };
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync('apps/desktop/lib/updates.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, {
    exports, console: { error() {}, log() {} }, process: { platform },
    setInterval(fn, delay) { const timer = { fn, delay, unref() {} }; timers.push(timer); return timer; },
    clearInterval(timer) { timer.cleared = true; },
    require(name) {
      if (name === 'electron') return { app, powerMonitor: power, autoUpdater: native, shell: { openExternal: async (url) => opened.push(url) } };
      if (name === 'electron-updater') return { autoUpdater: updater };
      throw new Error(name);
    },
  });
  const setup = () => exports.setupAutoUpdates(() => ({ isDestroyed: () => false, webContents: { send: (_channel, payload) => sent.push(payload) } }), (value) => quitting.push(value));
  setup();
  return { ...exports, setup, updater, native, app, power, sent, installs, quitting, timers, opened, checkCount: () => checks };
}

test('downloads in the background, preserves readiness and silently restarts exactly once', async () => {
  const h = harness();
  h.setup();
  assert.equal(h.timers.length, 1);
  assert.equal(h.updater.listenerCount('update-downloaded'), 1);
  assert.equal(h.updater.autoDownload, true);
  assert.equal(h.updater.autoInstallOnAppQuit, false);
  const download = deferred(); let checks = 0;
  h.updater.checkForUpdates = async () => {
    checks++;
    h.updater.emit('checking-for-update');
    h.updater.emit('update-available', { version: '1.1.0' });
    return { isUpdateAvailable: true, updateInfo: { version: '1.1.0' }, downloadPromise: download.promise };
  };
  assert.equal((await h.checkForUpdates()).status, 'downloading');
  assert.equal(h.getUpdateStatus().state, 'downloading');
  assert.equal((await h.checkForUpdates()).status, 'busy');
  h.updater.emit('download-progress', { percent: 42, bytesPerSecond: 10, transferred: 42, total: 100 });
  assert.equal(h.getUpdateStatus().percent, 42);
  h.updater.emit('update-downloaded', { version: '1.1.0' }); download.resolve([]);
  assert.equal((await h.checkForUpdates()).status, 'downloaded');
  assert.equal(checks, 1);
  assert.equal(h.getUpdateStatus().availableVersion, '1.1.0');
  assert.equal(h.quitting.length, 0);
  assert.equal((await h.quitAndInstall()).ok, true);
  assert.equal(h.getUpdateStatus().state, 'installing');
  assert.deepEqual(h.installs, [[true, true]]);
  assert.deepEqual(h.quitting, [true]);
  assert.equal((await h.quitAndInstall()).reason, 'busy');
  assert.equal(h.installs.length, 1);
});

test('unsigned macOS updates open the installer page without downloads, installation or quitting', async () => {
  const h = harness({ platform: 'darwin' });
  assert.equal(h.updater.autoDownload, false);
  assert.equal(h.updater.autoInstallOnAppQuit, false);
  assert.equal((await h.quitAndInstall()).reason, 'not-ready');
  h.updater.emit('update-available', { version: '1.1.0' });
  assert.equal(h.getUpdateStatus().state, 'update-available');
  assert.equal(h.getUpdateStatus().manualInstall, true);
  assert.equal((await h.quitAndInstall()).ok, true);
  assert.deepEqual(h.opened, ['https://github.com/nitives/Vaulty/releases/download/v1.1.0/Vaulty-1.1.0-x64.dmg']);
  assert.equal(h.installs.length, 0);
  assert.equal(h.quitting.length, 0);
});

test('download rejections are handled and can retry; installer errors restore close-to-tray behavior', async () => {
  const h = harness(); const download = deferred();
  h.updater.checkForUpdates = async () => {
    h.updater.emit('update-available', { version: '1.1.0' });
    return { isUpdateAvailable: true, updateInfo: { version: '1.1.0' }, downloadPromise: download.promise };
  };
  await h.checkForUpdates(); download.reject(new Error('network disconnected')); await tick();
  assert.equal(h.getUpdateStatus().state, 'error');
  h.updater.checkForUpdates = async () => { h.updater.emit('update-downloaded', { version: '1.1.0' }); return { isUpdateAvailable: true, updateInfo: { version: '1.1.0' } }; };
  await h.checkForUpdates();
  h.updater.quitAndInstall = () => h.updater.emit('error', new Error('installer failed'));
  assert.equal((await h.quitAndInstall()).ok, false);
  assert.deepEqual(h.quitting, [true, false]);
  assert.equal(h.getUpdateStatus().state, 'error');
  assert.equal((await h.checkForUpdates()).status, 'downloaded');
});

test('dev builds and premature install calls never quit, and concurrent checks do not overlap', async () => {
  const dev = harness({ packaged: false });
  assert.equal((await dev.checkForUpdates()).status, 'disabled-in-dev');
  assert.equal((await dev.quitAndInstall()).ok, false);
  assert.equal(dev.installs.length, 0);
  assert.equal(dev.timers.length, 0);
  const h = harness(); const check = deferred();
  assert.equal((await h.quitAndInstall()).reason, 'not-ready');
  h.updater.checkForUpdates = () => check.promise;
  const pending = h.checkForUpdates();
  assert.equal((await h.checkForUpdates()).status, 'busy');
  check.resolve({ isUpdateAvailable: false, updateInfo: { version: '1.0.5' } }); await pending;
  assert.equal(h.installs.length, 0);
});

test('periodic and resume checks stop at shutdown, and unsigned macOS errors stay actionable', async () => {
  const h = harness();
  h.timers[0].fn(); await tick();
  h.power.emit('resume'); await tick();
  assert.equal(h.checkCount(), 2);
  h.app.emit('before-quit');
  assert.equal(h.timers[0].cleared, true);
  assert.equal(h.power.listenerCount('resume'), 0);
  h.updater.emit('error', new Error('Code signature validation failed'));
  assert.match(h.getUpdateStatus().message, /not correctly signed/);
});
