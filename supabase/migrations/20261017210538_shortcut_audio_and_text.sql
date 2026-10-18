-- Allow MP3 files and plain-text notes through the existing paid, scoped capture path.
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

notify pgrst, 'reload schema';
