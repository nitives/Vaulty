const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadWebModule(filename, mocks, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../apps/web/src/lib', filename), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    module: { exports }, exports, console, URLSearchParams, ...globals,
    require(name) {
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected import: ${name}`);
    },
  }, { filename });
  return exports;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function settle() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function billingHarness() {
  let now = 1_000;
  let session = { user: { id: 'user-a' }, accessToken: 'token-a' };
  let fail = false;
  const requests = [];
  const mocks = {
    '@/lib/auth': { getActiveSession: async () => session },
    '@/lib/supabase': {
      supabaseConfig: { isConfigured: true, url: 'https://example.supabase.co' },
      getSupabaseHeaders: (token) => ({ Authorization: `Bearer ${token}` }),
      readSupabaseError: async () => 'request failed',
    },
    '@/lib/urls': { safeExternalHref: (url) => url },
  };
  const billing = loadWebModule('billing.ts', mocks, {
    Date: class extends Date { static now() { return now; } },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: !fail, json: async () => [{ status: 'active' }] };
    },
  });
  return {
    billing, requests,
    advance(ms) { now += ms; },
    switchAccount() { session = { user: { id: 'user-b' }, accessToken: 'token-b' }; },
    setFailure(value) { fail = value; },
  };
}

test('billing requests deduplicate across startup/sync/settings and expire within a minute', async () => {
  const h = billingHarness();
  const results = await Promise.all(Array.from({ length: 6 }, () => h.billing.getBillingEntitlements()));
  assert.equal(h.requests.length, 2);
  assert.ok(results.every((result) => h.billing.hasBillingSyncAccess(result)));
  await h.billing.getBillingEntitlements();
  assert.equal(h.requests.length, 2);
  h.advance(60_000);
  await h.billing.getBillingEntitlements();
  assert.equal(h.requests.length, 4);
});

test('manual billing refresh bypasses cached results and account changes do not share entitlements', async () => {
  const h = billingHarness();
  await h.billing.getBillingEntitlements();
  await h.billing.getBillingEntitlements({ forceRefresh: true });
  assert.equal(h.requests.length, 4);
  h.switchAccount();
  await h.billing.getBillingEntitlements();
  assert.equal(h.requests.length, 6);
  assert.ok(h.requests.slice(4).every(({ url }) => url.includes('user_id=eq.user-b')));
});

test('failed billing checks are retried immediately and entitlement expiry still denies access', async () => {
  const h = billingHarness();
  h.setFailure(true);
  await assert.rejects(h.billing.getBillingEntitlements(), /request failed/);
  h.setFailure(false);
  await h.billing.getBillingEntitlements();
  assert.equal(h.requests.length, 4);
  assert.equal(h.billing.hasBillingSyncAccess({
    sync: { status: 'active', active_until: new Date(500).toISOString() }, supporter: null,
  }), false);
});

function liveSyncHarness({ online = true, initialize, pull, subscribe } = {}) {
  let session = { user: { id: 'user-a' }, accessToken: 'token-a' };
  let compatible = true;
  let recordChange;
  let mounted = true;
  let hookIndex = 0;
  let scheduled = false;
  const hooks = [];
  const effects = [];
  const intervals = new Map();
  const timers = new Map();
  const timerDelays = [];
  const subscriptionSignals = [];
  const errors = [];
  let timerId = 0;
  const calls = { initialize: 0, pull: 0, full: 0, subscribe: 0, unsubscribe: 0, billing: 0 };
  const window = new EventTarget();
  window.setInterval = (callback) => { const id = ++timerId; intervals.set(id, callback); return id; };
  window.clearInterval = (id) => intervals.delete(id);
  const navigator = { onLine: online };
  function queueRender() {
    if (scheduled || !mounted) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; if (mounted) render(); });
  }
  const react = {
    useRef(initial) { const index = hookIndex++; return hooks[index] ??= { current: initial }; },
    useState(initial) {
      const index = hookIndex++;
      const state = hooks[index] ??= { value: initial };
      return [state.value, (next) => {
        state.value = typeof next === 'function' ? next(state.value) : next;
        queueRender();
      }];
    },
    useEffect(callback, dependencies) {
      const index = hookIndex++;
      const previous = hooks[index];
      if (previous && dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        hooks[index] = { dependencies, cleanup: callback() };
      });
    },
  };
  const { LiveSyncProvider } = loadWebModule('liveSync.tsx', {
    react,
    'react/jsx-runtime': { Fragment: 'fragment', jsx: () => null },
    '@/lib/auth': { useAuth: () => ({ session }) },
    '@/lib/billing': {
      getBillingEntitlements: async () => { calls.billing += 1; return {}; },
      hasBillingSyncAccess: () => true,
      VAULTY_BILLING_CHANGED_EVENT: 'billing-changed',
    },
    '@/lib/storage': {
      initializeLiveVaultSync: async () => { calls.initialize += 1; return initialize ? initialize() : { success: true }; },
      pullRemoteVaultNow: async () => { calls.pull += 1; return pull ? pull() : { success: true }; },
      syncVaultNow: async () => { calls.full += 1; return { success: true }; },
    },
    '@/lib/supabase': { supabaseConfig: { isConfigured: true } },
    '@/lib/sync': { subscribeToVaultRecordChanges: async (onChange, signal, onDisconnect) => {
      calls.subscribe += 1;
      recordChange = onChange;
      subscriptionSignals.push(signal);
      if (subscribe) return subscribe(onChange, signal, onDisconnect);
      return () => { calls.unsubscribe += 1; };
    } },
    '@/lib/syncAccount': { isSyncAccountCompatible: () => compatible, VAULTY_SYNC_ACCOUNT_CHANGED_EVENT: 'account-changed' },
  }, {
    window, navigator, AbortController,
    console: { ...console, error: (...args) => errors.push(args), warn: (...args) => errors.push(args) },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, callback); timerDelays.push(delay); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  function render() {
    hookIndex = 0;
    LiveSyncProvider({ children: null });
    for (const effect of effects.splice(0)) effect();
  }
  render();
  return {
    calls, intervals, window, navigator, subscriptionSignals, errors, timerDelays,
    replaceSession(token = session.accessToken) { session = { ...session, user: { ...session.user }, accessToken: token }; render(); },
    bindAccount(isCompatible = true) { compatible = isCompatible; window.dispatchEvent(new Event('account-changed')); },
    changeRecord() { recordChange(); },
    flushTimers() { const callbacks = [...timers.values()]; timers.clear(); for (const callback of callbacks) callback(); },
    unmount() { mounted = false; for (const hook of hooks) hook?.cleanup?.(); },
  };
}

test('new session objects and first vault binding do not restart live sync; refreshed tokens do', async () => {
  const h = liveSyncHarness();
  await settle();
  h.replaceSession();
  h.bindAccount();
  await settle();
  assert.equal(h.calls.initialize, 1);
  assert.equal(h.calls.subscribe, 1);
  h.replaceSession('refreshed-token');
  await settle();
  assert.equal(h.calls.initialize, 2);
  assert.equal(h.calls.subscribe, 2);
  assert.equal(h.calls.unsubscribe, 1);
  assert.equal(h.intervals.size, 1);
  h.bindAccount(false);
  await settle();
  assert.equal(h.intervals.size, 0);
  assert.equal(h.calls.unsubscribe, 2);
  h.unmount();
});

test('realtime retries failed joins with backoff and reconnects after a disconnect', async () => {
  let attempts = 0;
  let disconnect;
  let cleanups = 0;
  const h = liveSyncHarness({
    subscribe: async (_change, _signal, onDisconnect) => {
      attempts += 1;
      if (attempts < 3) throw new Error('join failed');
      disconnect = onDisconnect;
      return () => { cleanups += 1; };
    },
  });
  await settle();
  assert.equal(h.calls.initialize, 1);
  assert.deepEqual(h.timerDelays, [5000]);
  h.flushTimers();
  await settle();
  assert.deepEqual(h.timerDelays, [5000, 10000]);
  h.flushTimers();
  await settle();
  assert.equal(attempts, 3);
  disconnect();
  assert.deepEqual(h.timerDelays, [5000, 10000, 5000]);
  h.navigator.onLine = false;
  h.flushTimers();
  await settle();
  assert.equal(attempts, 3);
  h.navigator.onLine = true;
  h.window.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(attempts, 4);
  assert.equal(cleanups, 1);
  h.unmount();
  assert.equal(cleanups, 2);
});

test('unmount/token change during initialization cannot leak a reconciliation interval or overlap syncs', async () => {
  const active = deferred();
  const h = liveSyncHarness({ initialize: () => active.promise });
  await settle();
  h.replaceSession('refreshed-token');
  await settle();
  assert.equal(h.calls.initialize, 1);
  h.unmount();
  active.resolve({ success: true });
  await settle();
  assert.equal(h.calls.initialize, 1);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.calls.unsubscribe, 2);
});

test('a billing restart and unmount cancel pending joins without logging an outage', async () => {
  const h = liveSyncHarness({
    subscribe: (_onChange, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await settle();
  assert.equal(h.subscriptionSignals[0].aborted, false);
  h.window.dispatchEvent(new Event('billing-changed'));
  await settle();
  assert.equal(h.subscriptionSignals.length, 2);
  assert.equal(h.subscriptionSignals[0].aborted, true);
  assert.equal(h.subscriptionSignals[1].aborted, false);
  h.unmount();
  await settle();
  assert.equal(h.subscriptionSignals[1].aborted, true);
  assert.equal(h.calls.initialize, 0);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.errors.length, 0);
});

test('online reconciliation queued during a realtime pull retains full-sync priority', async () => {
  const activePull = deferred();
  const h = liveSyncHarness({ pull: () => activePull.promise });
  await settle();
  h.changeRecord();
  h.flushTimers();
  await settle();
  h.window.dispatchEvent(new Event('online'));
  h.changeRecord();
  h.flushTimers();
  assert.equal(h.calls.full, 0);
  activePull.resolve({ success: true });
  await settle();
  assert.equal(h.calls.pull, 1);
  assert.equal(h.calls.full, 1);
  h.unmount();
});

test('offline startup resumes billing, realtime, and initialization once online', async () => {
  const h = liveSyncHarness({ online: false });
  await settle();
  assert.equal(h.calls.billing, 0);
  h.navigator.onLine = true;
  h.window.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(h.calls.billing, 1);
  assert.equal(h.calls.subscribe, 1);
  assert.equal(h.calls.initialize, 1);
  assert.equal(h.intervals.size, 1);
  h.unmount();
});
