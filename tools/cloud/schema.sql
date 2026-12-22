-- Shaurya cloud backend: users (devices), licenses, and activity.
-- Run once in the Supabase SQL editor. Safe to run again.

create table if not exists public.shy_devices (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  name text not null default '',
  email text not null default '',
  status text not null default 'pending' check (status in ('pending', 'active', 'blocked', 'expired')),
  plan text not null default 'Personal',
  expires date,
  license_id text,
  os_version text not null default '',
  mac_model text not null default '',
  chip text not null default '',
  app_version text not null default '',
  launches integer not null default 0,
  chats integer not null default 0,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  activated_at timestamptz,
  blocked_at timestamptz
);

create table if not exists public.shy_events (
  id bigserial primary key,
  device_id uuid not null references public.shy_devices(id) on delete cascade,
  kind text not null,
  detail text not null default '',
  app_version text not null default '',
  at timestamptz not null default now()
);
create index if not exists shy_events_device_idx on public.shy_events (device_id, at desc);

alter table public.shy_devices enable row level security;
alter table public.shy_events enable row level security;

-- The app (anon key) cannot read or write the tables directly. It calls the
-- functions below with its device id and secret token.
revoke all on public.shy_devices from anon, authenticated;
revoke all on public.shy_events from anon, authenticated;
grant select, update on public.shy_devices to authenticated;
grant select on public.shy_events to authenticated;

drop policy if exists "owner reads devices" on public.shy_devices;
create policy "owner reads devices" on public.shy_devices for select to authenticated using (true);
drop policy if exists "owner updates devices" on public.shy_devices;
create policy "owner updates devices" on public.shy_devices for update to authenticated using (true) with check (true);
drop policy if exists "owner reads events" on public.shy_events;
create policy "owner reads events" on public.shy_events for select to authenticated using (true);

create or replace function public.shy_hash(p_token text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;

create or replace function public.shy_license_id() returns text
language sql volatile as $$
  select 'SHRY-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4))
      || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4))
$$;

create or replace function public.shy_state_json(d public.shy_devices) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'device_id', d.id,
    'status', d.status,
    'plan', d.plan,
    'expires', d.expires,
    'license_id', d.license_id,
    'name', d.name,
    'email', d.email,
    'activated_at', d.activated_at,
    'first_seen', d.first_seen,
    'last_seen', d.last_seen,
    'launches', d.launches,
    'chats', d.chats,
    'os_version', d.os_version,
    'mac_model', d.mac_model,
    'chip', d.chip,
    'app_version', d.app_version
  )
$$;

-- The app calls this at every start. The first call adds a new pending user.
-- Later calls update the details and count the launch.
create or replace function public.shy_register(
  p_name text,
  p_email text,
  p_token text,
  p_os text,
  p_model text,
  p_chip text,
  p_version text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_hash text := public.shy_hash(p_token);
  v_device public.shy_devices;
  v_name text := left(trim(coalesce(p_name, '')), 120);
  v_email text := left(trim(coalesce(p_email, '')), 200);
begin
  if length(coalesce(p_token, '')) < 20 then
    raise exception 'Bad device token';
  end if;
  if v_email <> '' and position('@' in v_email) = 0 then
    raise exception 'Add a valid email address';
  end if;

  select * into v_device from public.shy_devices where token_hash = v_hash;
  if found then
    update public.shy_devices
       set name = case when v_name <> '' then v_name else name end,
           email = case when v_email <> '' then v_email else email end,
           os_version = left(coalesce(p_os, ''), 80),
           mac_model = left(coalesce(p_model, ''), 120),
           chip = left(coalesce(p_chip, ''), 120),
           app_version = left(coalesce(p_version, ''), 40),
           launches = launches + 1,
           last_seen = now(),
           status = case when status = 'active' and expires is not null and expires < current_date then 'expired' else status end
     where id = v_device.id
     returning * into v_device;
    insert into public.shy_events (device_id, kind, detail, app_version)
    values (v_device.id, 'launch', '', left(coalesce(p_version, ''), 40));
  else
    insert into public.shy_devices (name, email, token_hash, os_version, mac_model, chip, app_version, launches)
    values (v_name, v_email, v_hash, left(coalesce(p_os, ''), 80), left(coalesce(p_model, ''), 120),
            left(coalesce(p_chip, ''), 120), left(coalesce(p_version, ''), 40), 1)
    returning * into v_device;
    insert into public.shy_events (device_id, kind, detail, app_version)
    values (v_device.id, 'launch', 'First start', left(coalesce(p_version, ''), 40));
  end if;

  return public.shy_state_json(v_device);
end;
$$;

-- The app asks this to see if the owner has activated it.
create or replace function public.shy_poll(p_id uuid, p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_device public.shy_devices;
begin
  select * into v_device
    from public.shy_devices
   where id = p_id and token_hash = public.shy_hash(p_token);
  if not found then
    raise exception 'Unknown device';
  end if;

  if v_device.status = 'active' and v_device.expires is not null and v_device.expires < current_date then
    update public.shy_devices set status = 'expired', last_seen = now()
     where id = v_device.id returning * into v_device;
    insert into public.shy_events (device_id, kind, detail)
    values (v_device.id, 'expired', 'License ended on ' || v_device.expires::text);
  else
    update public.shy_devices set last_seen = now() where id = v_device.id;
  end if;

  return public.shy_state_json(v_device);
end;
$$;

-- The app reports what it does: "chat" for each agent request.
create or replace function public.shy_event(p_id uuid, p_token text, p_kind text, p_detail text default '') returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_device public.shy_devices;
  v_kind text := case when p_kind in ('chat', 'project') then p_kind else 'other' end;
begin
  select * into v_device
    from public.shy_devices
   where id = p_id and token_hash = public.shy_hash(p_token);
  if not found then
    return;
  end if;
  if v_kind = 'chat' then
    update public.shy_devices set chats = chats + 1, last_seen = now() where id = v_device.id;
  end if;
  insert into public.shy_events (device_id, kind, detail, app_version)
  values (v_device.id, v_kind, left(coalesce(p_detail, ''), 160), v_device.app_version);
end;
$$;

-- Owner only: turn a user on. p_days null or 0 means lifetime.
create or replace function public.shy_admin_activate(p_id uuid, p_plan text, p_days integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_device public.shy_devices;
  v_plan text := coalesce(nullif(trim(coalesce(p_plan, '')), ''), 'Personal');
  v_expires date := case when p_days is null or p_days <= 0 then null else current_date + p_days end;
begin
  if coalesce(auth.role(), '') <> 'authenticated' then
    raise exception 'Owner sign in required';
  end if;
  update public.shy_devices
     set status = 'active',
         plan = v_plan,
         expires = v_expires,
         license_id = coalesce(license_id, public.shy_license_id()),
         activated_at = coalesce(activated_at, now()),
         blocked_at = null,
         last_seen = last_seen
   where id = p_id
   returning * into v_device;
  if not found then
    raise exception 'User not found';
  end if;
  insert into public.shy_events (device_id, kind, detail)
  values (v_device.id, 'activated', v_plan || ' · ' || coalesce('until ' || v_expires::text, 'lifetime'));
  return public.shy_state_json(v_device);
end;
$$;

-- Owner only: put a user on hold ("blocked") or back to waiting ("pending").
create or replace function public.shy_admin_set_status(p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_device public.shy_devices;
begin
  if coalesce(auth.role(), '') <> 'authenticated' then
    raise exception 'Owner sign in required';
  end if;
  if p_status not in ('pending', 'blocked') then
    raise exception 'Bad status';
  end if;
  update public.shy_devices
     set status = p_status,
         blocked_at = case when p_status = 'blocked' then now() else blocked_at end
   where id = p_id
   returning * into v_device;
  if not found then
    raise exception 'User not found';
  end if;
  insert into public.shy_events (device_id, kind, detail)
  values (v_device.id, case when p_status = 'blocked' then 'blocked' else 'reopened' end, '');
  return public.shy_state_json(v_device);
end;
$$;

-- Who can call what.
revoke all on function public.shy_hash(text) from public, anon, authenticated;
revoke all on function public.shy_license_id() from public, anon, authenticated;
revoke all on function public.shy_state_json(public.shy_devices) from public, anon, authenticated;
revoke all on function public.shy_register(text, text, text, text, text, text, text) from public;
revoke all on function public.shy_poll(uuid, text) from public;
revoke all on function public.shy_event(uuid, text, text, text) from public;
revoke all on function public.shy_admin_activate(uuid, text, integer) from public, anon;
revoke all on function public.shy_admin_set_status(uuid, text) from public, anon;

grant execute on function public.shy_register(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.shy_poll(uuid, text) to anon, authenticated;
grant execute on function public.shy_event(uuid, text, text, text) to anon, authenticated;
grant execute on function public.shy_admin_activate(uuid, text, integer) to authenticated;
grant execute on function public.shy_admin_set_status(uuid, text) to authenticated;

notify pgrst, 'reload schema';
