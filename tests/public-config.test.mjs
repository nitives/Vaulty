import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePublicConfig } from '../apps/web/public-config.mjs';

test('fresh checkout builds with public configuration without an env file', () => {
  const config = resolvePublicConfig({});
  assert.match(config.NEXT_PUBLIC_SUPABASE_URL, /^https:\/\//);
  assert.match(config.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, /^sb_publishable_/);
});

test('explicit configuration overrides defaults and normalizes whitespace', () => {
  assert.deepEqual(resolvePublicConfig({NEXT_PUBLIC_SUPABASE_URL: ' https://example.supabase.co/ ', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ' sb_publishable_test '}), {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  });
});

test('missing, secret, and malformed configuration fail before packaging', () => {
  for (const key of ['', 'sb_secret_example', 'eyJservice-role']) {
    assert.throws(() => resolvePublicConfig({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key }));
  }
  for (const url of ['', 'invalid', 'file:///tmp', 'https://user:password@example.com', 'https://example.com/path', 'https://example.com/?query=1']) {
    assert.throws(() => resolvePublicConfig({ NEXT_PUBLIC_SUPABASE_URL: url }));
  }
});
