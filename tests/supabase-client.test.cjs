const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const ts = require('typescript');

const sourcePath = path.resolve(__dirname, '../apps/web/src/lib/supabase.ts');

function loadSupabase(configured = true) {
  const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require: createRequire(sourcePath),
    process: {
      env: configured ? {
        NEXT_PUBLIC_SUPABASE_URL: 'https://vaulty-test.supabase.co',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      } : {},
    },
    Map,
    Error,
  }, { filename: sourcePath });
  return exports;
}

test('SDK clients reuse tokens without extra auth requests and isolate refreshed sessions', async (t) => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, authorization: new Headers(init.headers).get('Authorization') });
    assert.ok(!url.includes('/auth/v1/'), 'Storage should not validate a session again');
    return new Response(JSON.stringify({ Key: 'vault-assets/user/file.jpg' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const supabase = loadSupabase();
    const session = { accessToken: 'test-user-a-token', refreshToken: 'test-refresh-a' };
    const clients = await Promise.all(Array.from({ length: 26 }, () =>
      supabase.createAuthedSupabaseBrowserClient({ ...session })));

    await t.test('concurrent uploads share one client and send only storage requests', async () => {
      assert.ok(clients.every((client) => client === clients[0]));
      assert.equal(requests.length, 0);
      await Promise.all(clients.map((client, index) =>
        client.storage.from(supabase.VAULT_ASSETS_BUCKET).upload(
          `user-a/file-${index}.jpg`, new Blob(['image']), { upsert: true },
        )));
      assert.equal(requests.length, 26);
      assert.ok(requests.every((request) => request.url.includes('/storage/v1/object/')));
      assert.ok(requests.every((request) => request.authorization === `Bearer ${session.accessToken}`));
    });

    await t.test('refreshes and account changes do not mutate in-flight client credentials', async () => {
      const refreshed = await supabase.createAuthedSupabaseBrowserClient({
        accessToken: 'test-user-a-refreshed-token', refreshToken: 'test-refresh-a-next',
      });
      const otherAccount = await supabase.createAuthedSupabaseBrowserClient({
        accessToken: 'test-user-b-token', refreshToken: 'test-refresh-b',
      });
      assert.notEqual(refreshed, clients[0]);
      assert.notEqual(otherAccount, refreshed);
      const before = requests.length;
      for (const client of [refreshed, otherAccount, clients[0]]) {
        await client.storage.from(supabase.VAULT_ASSETS_BUCKET).upload('file.jpg', new Blob(['image']));
      }
      assert.deepEqual(requests.slice(before).map((request) => request.authorization), [
        'Bearer test-user-a-refreshed-token', 'Bearer test-user-b-token', 'Bearer test-user-a-token',
      ]);
      assert.equal(await supabase.createAuthedSupabaseBrowserClient(session), clients[0]);
    });

    await t.test('realtime uses the same token and channel cleanup remains available', async () => {
      const client = clients[0];
      await client.realtime.setAuth();
      assert.equal(client.realtime.accessTokenValue, session.accessToken);
      const channel = client.channel('vault-records:user-a');
      assert.equal(client.getChannels().length, 1);
      await client.removeChannel(channel);
      assert.equal(client.getChannels().length, 0);
      assert.equal(client.realtime.isConnected(), false);
    });

    await t.test('missing configuration or token fails without a network request', async () => {
      const before = requests.length;
      await assert.rejects(() => supabase.createAuthedSupabaseBrowserClient({
        accessToken: '', refreshToken: '',
      }), /Sign in/);
      await assert.rejects(() => loadSupabase(false).createAuthedSupabaseBrowserClient(session), /not configured/);
      assert.equal(requests.length, before);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
