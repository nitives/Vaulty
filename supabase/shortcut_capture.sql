-- Apply after vaulty_sync.sql. No plain-text Shortcut credentials are persisted.
create table if not exists public.shortcut_upload_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token_digest text not null unique check (token_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

alter table public.shortcut_upload_tokens enable row level security;
revoke all on table public.shortcut_upload_tokens from public, anon, authenticated;
grant select (user_id, created_at, last_used_at, revoked_at) on public.shortcut_upload_tokens to authenticated;
grant select, insert, update, delete on public.shortcut_upload_tokens to service_role;
drop policy if exists "Users can read their own Shortcut status" on public.shortcut_upload_tokens;
create policy "Users can read their own Shortcut status"
on public.shortcut_upload_tokens for select to authenticated
using ((select auth.uid()) = user_id);

-- Only the capture Edge Function's service client can call this transaction.
-- Locks make revocation/rotation and subscription updates serial with publication.
create or replace function public.publish_shortcut_capture(credential_digest text, item jsonb)
returns table (id text, type text, created_at timestamptz)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  owner_id uuid;
  entitlement public.sync_entitlements%rowtype;
  saved public.vault_records%rowtype;
  captured_at timestamptz := clock_timestamp();
begin
  select user_id into owner_id from public.shortcut_upload_tokens
  where token_digest = credential_digest and revoked_at is null
  for update;
  if owner_id is null then
    raise exception 'Invalid Shortcut credential.' using errcode = '42501';
  end if;
  select * into entitlement from public.sync_entitlements
  where user_id = owner_id for share;
  if entitlement.user_id is null
    or entitlement.plan not in ('sync_monthly', 'sync_yearly')
    or entitlement.status not in ('active', 'trialing')
    or (entitlement.active_until is not null and entitlement.active_until <= captured_at) then
    raise exception 'An active Sync subscription is required.' using errcode = '42501';
  end if;
  if item->>'id' is null or item->>'id' !~ '^shortcut-[a-f0-9-]{36}$'
    or item->>'type' is null
    or item->>'type' not in ('image', 'link', 'audio', 'note') then
    raise exception 'Invalid captured item.' using errcode = '22023';
  end if;
  insert into public.vault_records (user_id, collection, record_id, payload, updated_at, deleted_at)
  values (owner_id, 'items', item->>'id', item, (item->>'updatedAt')::timestamptz, null)
  on conflict (user_id, collection, record_id) do nothing;
  select * into saved from public.vault_records
  where user_id = owner_id and collection = 'items' and record_id = item->>'id';
  if saved.deleted_at is not null then
    raise exception 'The shared item was deleted.' using errcode = '22023';
  end if;
  update public.shortcut_upload_tokens set last_used_at = captured_at where user_id = owner_id;
  return query select saved.record_id, saved.payload->>'type', (saved.payload->>'createdAt')::timestamptz;
end;
$$;
revoke all on function public.publish_shortcut_capture(text, jsonb) from public, anon, authenticated;
grant execute on function public.publish_shortcut_capture(text, jsonb) to service_role;

-- vault_records already belongs to supabase_realtime in vaulty_sync.sql.
-- Reuse it so open desktops receive the item through their existing subscription.
notify pgrst, 'reload schema';
