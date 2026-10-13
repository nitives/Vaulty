const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const old = '2026-10-13T08:00:00.000Z';
const fresh = '2026-10-13T09:00:00.000Z';
const source = ts.transpileModule(fs.readFileSync('apps/web/src/lib/sync.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const row = (id, updated = old, deleted = null) => ({
  collection: 'items', record_id: id, payload: { id, content: id, createdAt: old, updatedAt: updated },
  updated_at: updated, deleted_at: deleted,
});
const snapshot = (records) => ({ items: records, folders: [], pages: [], settings: [] });

function harness(remote = [], { missingRpc = false, pending = [], failPatch = false } = {}) {
  const requests = [];
  const cleared = [];
  let clock = Date.now();
  const context = {
    exports: {}, URLSearchParams, Date: class extends Date { static now() { return clock; } },
    require(name) {
      if (name === '@/lib/auth') return { getActiveSession: async () => ({ accessToken: 'test', user: { id: 'owner' } }) };
      if (name === '@/lib/billing') return { getBillingEntitlements: async () => ({}), hasBillingSyncAccess: () => true };
      if (name === '@/lib/electron') return { getElectronAPI: () => null };
      if (name === '@/lib/supabase') return {
        supabaseConfig: { isConfigured: true, url: 'https://test.supabase.co' },
        getSupabaseHeaders: () => ({}), readSupabaseError: async (response) => (await response.json()).message,
      };
      if (name === '@/lib/syncAccount') return {
        getPendingDeletions: () => pending,
        clearPendingDeletions: (owner, deletions) => cleared.push(...deletions),
        requireCompatibleSyncAccount: () => {}, SyncAccountMismatchError: class extends Error {},
      };
      throw new Error(`Unexpected module ${name}`);
    },
    async fetch(raw, init = {}) {
      const url = new URL(raw); const method = init.method ?? 'GET';
      requests.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
      if (url.pathname.endsWith('/rpc/upsert_vault_records')) {
        return new Response(JSON.stringify(missingRpc ? { message: 'Could not find upsert_vault_records in the schema cache' } : requests.at(-1).body.records.length), { status: missingRpc ? 404 : 200 });
      }
      if (method === 'GET') {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 1000);
        return new Response(JSON.stringify(remote.slice(offset, offset + limit)));
      }
      if (method === 'POST') return new Response(JSON.stringify(requests.at(-1).body), { status: 201 });
      if (method === 'PATCH') return new Response(JSON.stringify(failPatch ? { message: 'temporarily unavailable' } : [{}]), { status: failPatch ? 503 : 200 });
      throw new Error(`Unexpected request ${method}`);
    },
  };
  vm.runInNewContext(source, context);
  return { api: context.exports, requests, cleared, advance: (ms) => { clock += ms; } };
}

test('98 unchanged records reconcile using one read and no writes', async () => {
  const remote = Array.from({ length: 98 }, (_, i) => row(String(i)));
  const h = harness(remote);
  for (let i = 0; i < 2; i++) {
    const result = await h.api.syncVaultSnapshot(snapshot(remote.map((r) => r.payload)));
    assert.equal(result.success, true); assert.equal(result.pushed, 0);
  }
  assert.deepEqual(h.requests.map((r) => r.method), ['GET', 'GET']);
});

test('only offline/newer edits are pushed; remote updates and tombstones win', async () => {
  const remote = [row('unchanged'), row('local-edit'), row('remote-edit', fresh), row('deleted', fresh, fresh)];
  const h = harness(remote);
  const result = await h.api.syncVaultSnapshot(snapshot([
    remote[0].payload, { ...remote[1].payload, updatedAt: fresh },
    { ...row('remote-edit').payload }, row('deleted').payload, row('new', fresh).payload,
  ]));
  assert.equal(result.success, true);
  const write = h.requests.find((r) => r.method === 'POST');
  assert.deepEqual(write.body.records.map((r) => r.record_id).sort(), ['local-edit', 'new']);
  assert.equal(result.snapshot.items.some((r) => r.id === 'deleted'), false);
  assert.equal(result.snapshot.items.find((r) => r.id === 'remote-edit').updatedAt, fresh);
});

test('legacy fallback skips unchanged records, bulk inserts new records, and only patches edits', async () => {
  const h = harness([row('unchanged'), row('edited')], { missingRpc: true });
  const result = await h.api.syncVaultSnapshot(snapshot([row('unchanged').payload, row('edited', fresh).payload, row('new', fresh).payload]));
  assert.equal(result.success, true);
  const patches = h.requests.filter((r) => r.method === 'PATCH');
  assert.equal(patches.length, 1);
  assert.equal(patches[0].url.searchParams.get('record_id'), 'eq.edited');
  assert.equal(patches[0].url.searchParams.get('updated_at'), `lt.${fresh}`);
  const inserts = h.requests.filter((r) => r.method === 'POST' && !r.url.pathname.includes('/rpc/'));
  assert.equal(inserts.length, 1); assert.deepEqual(inserts[0].body.map((r) => r.record_id), ['new']);
});

test('missing RPC checks are bounded and retry after deployment; old changes never overwrite server data', async () => {
  const h = harness([row('a', fresh)], { missingRpc: true });
  assert.equal(await h.api.pushCollectionRecords('items', [row('a').payload]), 0);
  assert.equal(await h.api.pushCollectionRecords('items', [row('a').payload]), 0);
  assert.equal(h.requests.filter((r) => r.url.pathname.includes('/rpc/')).length, 1);
  assert.equal(h.requests.filter((r) => r.method === 'PATCH').length, 0);
  h.advance(5 * 60 * 1000 + 1);
  await h.api.pushCollectionRecords('items', [row('a').payload]);
  assert.equal(h.requests.filter((r) => r.url.pathname.includes('/rpc/')).length, 2);
});

test('pending deletions are pushed without resurrecting the earlier remote copy', async () => {
  const pending = [{ collection: 'items', recordId: 'a', deletedAt: fresh }];
  const h = harness([row('a')], { pending });
  const result = await h.api.syncVaultSnapshot(snapshot([]));
  assert.equal(result.success, true); assert.equal(result.snapshot.items.length, 0);
  assert.equal(h.cleared.length, 1);
  assert.equal(h.requests.filter((r) => r.method === 'POST').length, 1);
  assert.equal(h.requests.find((r) => r.method === 'POST').body.records[0].deleted_at, fresh);
});

test('failed deletion writes retain pending changes for retry', async () => {
  const pending = [{ collection: 'items', recordId: 'a', deletedAt: fresh }];
  const h = harness([row('a')], { pending, missingRpc: true, failPatch: true });
  const result = await h.api.syncVaultSnapshot(snapshot([]));
  assert.equal(result.success, false); assert.equal(h.cleared.length, 0);
});

test('large vaults read all pages before deciding records are missing', async () => {
  const remote = Array.from({ length: 1001 }, (_, i) => row(String(i)));
  const h = harness(remote);
  const result = await h.api.syncVaultSnapshot(snapshot(remote.map((r) => r.payload)));
  assert.equal(result.success, true); assert.equal(result.pushed, 0);
  assert.deepEqual(h.requests.map((r) => r.url.searchParams.get('offset')), ['0', '1000']);
});
