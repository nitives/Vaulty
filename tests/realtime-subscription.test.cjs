const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');
const { webcrypto } = require('node:crypto');

const source = ts.transpileModule(fs.readFileSync('apps/web/src/lib/sync.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

async function settle() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function harness({ session, removal } = {}) {
  const client = createClient('https://vaulty-test.supabase.co', 'sb_publishable_test', {
    accessToken: async () => 'test-token',
    realtime: { disconnectOnEmptyChannelsAfterMs: 0 },
  });
  const channels = [];
  const timers = new Map();
  const removals = [];
  let timerId = 0;
  const createChannel = client.channel.bind(client);
  client.channel = (topic) => {
    // Keep the real SDK's topic reuse and listener-registration guards. Only
    // replace network acknowledgements so overlapping joins/leaves are controllable.
    const channel = createChannel(topic);
    if (!channels.includes(channel)) {
      channels.push(channel);
      channel.subscribe = (callback) => {
        channel.state = 'joining';
        channel.reportStatus = (status, error) => {
          if (status === 'SUBSCRIBED') channel.state = 'joined';
          callback(status, error);
        };
        return channel;
      };
      channel.unsubscribe = async () => {
        removals.push(channel);
        await removal;
        channel.state = 'closed';
        client.realtime._remove(channel);
        return 'ok';
      };
    }
    return channel;
  };
  const mocks = {
    '@/lib/auth': { getActiveSession: async () => session ?? { accessToken: 'test-token', user: { id: 'owner' } } },
    '@/lib/billing': {},
    '@/lib/electron': {},
    '@/lib/supabase': {
      supabaseConfig: { isConfigured: true },
      createAuthedSupabaseBrowserClient: async () => client,
    },
    '@/lib/syncAccount': { requireCompatibleSyncAccount() {} },
  };
  const exports = {};
  vm.runInNewContext(source, {
    exports, crypto: webcrypto, URLSearchParams,
    window: {
      setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; },
      clearTimeout(id) { timers.delete(id); },
    },
    require(name) {
      assert.ok(name in mocks, `Unexpected import: ${name}`);
      return mocks[name];
    },
  });
  return { subscribe: exports.subscribeToVaultRecordChanges, client, channels, removals, timers };
}

test('overlapping joins use independent channels and retain the owner filter', async () => {
  const h = harness();
  let changes = 0;
  const first = h.subscribe(() => { changes += 1; });
  first.catch(() => {});
  await settle();
  const second = h.subscribe(() => { changes += 10; });
  second.catch(() => {});
  await settle();
  assert.equal(h.channels.length, 2);
  assert.notEqual(h.channels[0].topic, h.channels[1].topic);
  for (const channel of h.channels) {
    assert.equal(channel.bindings.postgres_changes[0].filter.filter, 'user_id=eq.owner');
    channel.reportStatus('SUBSCRIBED');
    channel.bindings.postgres_changes[0].callback({});
  }
  assert.equal(changes, 11);
  const unsubscribe = await Promise.all([first, second]);
  unsubscribe.forEach((cleanup) => cleanup());
  await settle();
  assert.equal(h.client.getChannels().length, 0);
  assert.equal(h.timers.size, 0);
});

test('a replacement subscription does not reuse a channel awaiting teardown', async () => {
  let finishRemoval;
  const h = harness({ removal: new Promise((resolve) => { finishRemoval = resolve; }) });
  const first = h.subscribe(() => {});
  await settle();
  h.channels[0].reportStatus('SUBSCRIBED');
  const cleanupFirst = await first;
  cleanupFirst();
  const second = h.subscribe(() => {});
  second.catch(() => {});
  await settle();
  assert.equal(h.channels.length, 2);
  h.channels[1].reportStatus('SUBSCRIBED');
  const cleanupSecond = await second;
  cleanupSecond();
  finishRemoval();
  await settle();
  assert.equal(h.client.getChannels().length, 0);
});

test('cancelling a pending join removes it once and ignores late notifications', async () => {
  const h = harness();
  const controller = new AbortController();
  let changes = 0;
  const pending = h.subscribe(() => { changes += 1; }, controller.signal);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await settle();
  controller.abort();
  await rejected;
  h.channels[0].reportStatus('SUBSCRIBED');
  h.channels[0].bindings.postgres_changes[0].callback({});
  assert.equal(changes, 0);
  assert.equal(h.removals.length, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.client.getChannels().length, 0);
});

test('cancellation while checking the session never creates a channel', async () => {
  let resolveSession;
  const h = harness({ session: new Promise((resolve) => { resolveSession = resolve; }) });
  const controller = new AbortController();
  const pending = h.subscribe(() => {}, controller.signal);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  controller.abort();
  resolveSession({ accessToken: 'test-token', user: { id: 'owner' } });
  await rejected;
  assert.equal(h.channels.length, 0);
});

test('failed and timed-out joins clear timers and remove their channels', async () => {
  for (const status of ['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED', 'local timeout']) {
    const h = harness();
    const pending = h.subscribe(() => {});
    const rejected = assert.rejects(pending, /Vaulty realtime subscription/);
    await settle();
    if (status === 'local timeout') [...h.timers.values()][0]();
    else h.channels[0].reportStatus(status);
    await rejected;
    assert.equal(h.removals.length, 1);
    assert.equal(h.timers.size, 0);
    assert.equal(h.client.getChannels().length, 0);
  }
});

test('join failures retain the SDK error and connected channels report a disconnect once', async () => {
  const h = harness();
  const cause = new Error('join rejected');
  const pending = h.subscribe(() => {});
  const rejected = assert.rejects(pending, (error) => {
    assert.match(error.message, /CHANNEL_ERROR.*join rejected/);
    assert.equal(error.cause, cause);
    return true;
  });
  await settle();
  h.channels[0].reportStatus('CHANNEL_ERROR', cause);
  await rejected;

  let disconnects = 0;
  const connected = h.subscribe(() => {}, undefined, () => { disconnects += 1; });
  await settle();
  h.channels[1].reportStatus('SUBSCRIBED');
  const cleanup = await connected;
  h.channels[1].reportStatus('CHANNEL_ERROR');
  h.channels[1].reportStatus('CLOSED');
  assert.equal(disconnects, 1);
  cleanup();
});
