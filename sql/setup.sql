-- Class archive Supabase setup (final, standalone).
-- Execute this complete file once in Supabase SQL Editor against an empty
-- project. It creates every current table, index, constraint, function,
-- trigger, RLS policy, and Storage configuration in dependency order.
-- Most DDL is idempotent. Do not put a real invite-code pepper in source
-- control: set it manually after this script as documented below.
--
-- This script creates:
-- 1. one-time invite code hash table
-- 2. verify_invite_code(input_code text) RPC
-- 3. read-only content tables used by the frontend, including page messages
-- 4. RLS policies for necessary read access
-- 5. Storage signed URL support for the private bucket
--
-- It does not insert real invite codes. After this file succeeds, run
-- scripts/generate-invite-codes.mjs locally to add hashed invite codes.
-- Before using invite codes, set the same pepper used by the local generator:
-- insert into public.invite_code_settings (id, pepper)
-- values (1, 'replace-with-a-long-random-secret')
-- on conflict (id) do update set pepper = excluded.pepper, updated_at = now();

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- One-time invite codes
-- ---------------------------------------------------------------------------

create table if not exists public.invite_code_settings (
    id smallint primary key default 1 check (id = 1),
    pepper text not null check (length(pepper) >= 16),
    updated_at timestamptz not null default now()
);

create table if not exists public.invite_codes (
    id uuid primary key default gen_random_uuid(),
    code_hash text not null unique,
    used boolean not null default false,
    used_at timestamptz,
    created_at timestamptz not null default now(),
    expires_at timestamptz,
    note text,
    access_level text not null default 'normal' check (access_level in ('normal', 'admin'))
);

create table if not exists public.invite_access_sessions (
    id uuid primary key default gen_random_uuid(),
    token_hash text not null unique,
    created_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    expires_at timestamptz not null default (now() + interval '365 days'),
    revoked_at timestamptz,
    access_level text not null default 'normal' check (access_level in ('normal', 'admin')),
    last_origin_hash text,
    refresh_window_started_at timestamptz,
    refresh_count integer not null default 0,
    risk_flags text[] not null default '{}'::text[],
    risk_flagged_at timestamptz
);

alter table public.invite_codes
add column if not exists access_level text not null default 'normal';

alter table public.invite_access_sessions
add column if not exists access_level text not null default 'normal';

alter table public.invite_access_sessions add column if not exists expires_at timestamptz;
update public.invite_access_sessions set expires_at = created_at + interval '365 days' where expires_at is null;
alter table public.invite_access_sessions alter column expires_at set default (now() + interval '365 days');
alter table public.invite_access_sessions alter column expires_at set not null;
alter table public.invite_access_sessions add column if not exists last_origin_hash text;
alter table public.invite_access_sessions add column if not exists refresh_window_started_at timestamptz;
alter table public.invite_access_sessions add column if not exists refresh_count integer not null default 0;
alter table public.invite_access_sessions add column if not exists risk_flags text[] not null default '{}'::text[];
alter table public.invite_access_sessions add column if not exists risk_flagged_at timestamptz;

alter table public.invite_codes
alter column access_level set default 'normal';

update public.invite_codes
set access_level = 'normal'
where access_level is null
   or access_level not in ('normal', 'admin');

alter table public.invite_codes
alter column access_level set not null;

alter table public.invite_access_sessions
alter column access_level set default 'normal';

update public.invite_access_sessions
set access_level = 'normal'
where access_level is null
   or access_level not in ('normal', 'admin');

alter table public.invite_access_sessions
alter column access_level set not null;

alter table public.invite_codes
drop constraint if exists invite_codes_access_level_check;

alter table public.invite_codes
add constraint invite_codes_access_level_check
check (access_level in ('normal', 'admin'));

alter table public.invite_access_sessions
drop constraint if exists invite_access_sessions_access_level_check;

alter table public.invite_access_sessions
add constraint invite_access_sessions_access_level_check
check (access_level in ('normal', 'admin'));

alter table public.invite_access_sessions
drop constraint if exists invite_access_sessions_token_hash_format_check;

alter table public.invite_access_sessions
add constraint invite_access_sessions_token_hash_format_check
check (token_hash ~ '^[0-9a-f]{64}$');

create index if not exists invite_access_sessions_active_idx
on public.invite_access_sessions (revoked_at, expires_at, last_seen_at);

create table if not exists public.invite_code_attempts (
    id bigint generated by default as identity primary key,
    attempt_hash text not null,
    attempted_at timestamptz not null default now(),
    success boolean not null default false
);

create index if not exists invite_code_attempts_recent_idx
on public.invite_code_attempts (attempt_hash, attempted_at desc);

create index if not exists invite_code_attempts_cleanup_idx
on public.invite_code_attempts (attempted_at);

alter table public.invite_codes enable row level security;
alter table public.invite_access_sessions enable row level security;
alter table public.invite_code_settings enable row level security;
alter table public.invite_code_attempts enable row level security;
revoke all on public.invite_codes from public;
revoke all on public.invite_access_sessions from public;
revoke all on public.invite_code_settings from public;
revoke all on public.invite_code_attempts from public;
revoke all on public.invite_codes from anon, authenticated;
revoke all on public.invite_access_sessions from anon, authenticated;
revoke all on public.invite_code_settings from anon, authenticated;
revoke all on public.invite_code_attempts from anon, authenticated;

-- These tables are reachable only from SECURITY DEFINER functions. Remove
-- every historical policy as well as every frontend grant so an old policy
-- cannot become active again after a future grant change.
do $$
declare
    item record;
begin
    for item in
        select p.polname as policy_name, n.nspname as schema_name, c.relname as table_name
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in (
              'invite_codes',
              'invite_access_sessions',
              'invite_code_settings',
              'invite_code_attempts'
          )
    loop
        execute format(
            'drop policy if exists %I on %I.%I',
            item.policy_name,
            item.schema_name,
            item.table_name
        );
    end loop;
end;
$$;

create or replace function public.hash_invite_secret(raw_value text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    pepper_value text;
begin
    select pepper into pepper_value
      from public.invite_code_settings
     where id = 1;
    if pepper_value is null or length(pepper_value) < 16 then
        raise exception 'Invite code pepper is not configured';
    end if;
    return encode(
        extensions.digest(
            convert_to(pepper_value || ':' || coalesce(raw_value, ''), 'UTF8'),
            'sha256'
        ),
        'hex'
    );
end;
$$;

create or replace function public.invite_request_fingerprint()
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    headers jsonb;
    ip_value text;
begin
    headers := nullif(current_setting('request.headers', true), '')::jsonb;
    ip_value := coalesce(
        headers->>'cf-connecting-ip',
        headers->>'x-real-ip',
        split_part(headers->>'x-forwarded-for', ',', 1),
        'unknown'
    );
    return public.hash_invite_secret('rate:ip:' || left(coalesce(ip_value, 'unknown'), 96));
exception when others then
    return public.hash_invite_secret('rate:ip:unknown');
end;
$$;

create or replace function public.verify_invite_code(input_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    normalized_code text := upper(regexp_replace(trim(coalesce(input_code, '')), '\s+', '', 'g'));
    target_hash text;
    consumed_access_level text;
    access_token text;
    attempt_hash_value text;
    code_attempt_hash_value text;
    global_attempt_hash_value text;
    recent_failures integer;
    recent_code_failures integer;
    recent_global_attempts integer;
begin
    attempt_hash_value := public.invite_request_fingerprint();
    code_attempt_hash_value := public.hash_invite_secret('rate:code:' || normalized_code);
    global_attempt_hash_value := public.hash_invite_secret('rate:global');

    perform pg_advisory_xact_lock(hashtext('classrecord-invite-rate-limit'));

    select count(*)::integer
      into recent_failures
      from public.invite_code_attempts
     where attempt_hash = attempt_hash_value
       and success = false
       and attempted_at > now() - interval '15 minutes';

    select count(*)::integer
      into recent_code_failures
      from public.invite_code_attempts
     where attempt_hash = code_attempt_hash_value
       and success = false
       and attempted_at > now() - interval '30 minutes';

    select count(*)::integer
      into recent_global_attempts
      from public.invite_code_attempts
     where attempt_hash = global_attempt_hash_value
       and attempted_at > now() - interval '5 minutes';

    if recent_failures >= 20
       or recent_code_failures >= 10
       or recent_global_attempts >= 300 then
        -- Do not append more rows after a limiter has opened. Continuing to
        -- write three rows per rejected request would turn the limiter itself
        -- into a write-amplification and table-growth path under sustained
        -- abuse. Existing rows already preserve the evidence that opened it.
        return jsonb_build_object('ok', false);
    end if;

    if normalized_code = '' or length(normalized_code) > 64 then
        insert into public.invite_code_attempts (attempt_hash, success)
        values
            (attempt_hash_value, false),
            (code_attempt_hash_value, false),
            (global_attempt_hash_value, false);
        return jsonb_build_object('ok', false);
    end if;

    target_hash := public.hash_invite_secret(normalized_code);

    update public.invite_codes
       set used = true,
           used_at = now()
     where code_hash = target_hash
       and used = false
       and (expires_at is null or expires_at > now())
     returning access_level into consumed_access_level;

    if consumed_access_level is not null then
        access_token := encode(extensions.gen_random_bytes(32), 'hex');
        insert into public.invite_access_sessions (token_hash, access_level, last_origin_hash)
        values (public.hash_invite_secret(access_token), consumed_access_level, attempt_hash_value);
        insert into public.invite_code_attempts (attempt_hash, success)
        values
            (attempt_hash_value, true),
            (code_attempt_hash_value, true),
            (global_attempt_hash_value, true);
        return jsonb_build_object('ok', true, 'accessToken', access_token);
    end if;

    insert into public.invite_code_attempts (attempt_hash, success)
    values
        (attempt_hash_value, false),
        (code_attempt_hash_value, false),
        (global_attempt_hash_value, false);
    return jsonb_build_object('ok', false);
end;
$$;

create or replace function public.has_class_record_admin_access()
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
    headers jsonb;
    access_token text;
begin
    headers := nullif(current_setting('request.headers', true), '')::jsonb;
    access_token := coalesce(headers->>'x-class-record-access', '');
    if length(access_token) <> 64 then
        return false;
    end if;
    return exists (
        select 1
          from public.invite_access_sessions
         where token_hash = public.hash_invite_secret(access_token)
           and access_level = 'admin'
           and revoked_at is null
           and last_seen_at > now() - interval '90 days'
           and expires_at > now()
           and created_at > now() - interval '365 days'
    );
exception when others then
    return false;
end;
$$;

create or replace function public.refresh_invite_access(input_token text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    target_hash text;
    current_origin_hash text;
    target_session public.invite_access_sessions%rowtype;
    next_window_started_at timestamptz;
    next_refresh_count integer;
    next_risk_flags text[];
    mark_risk boolean := false;
begin
    if input_token is null or length(trim(input_token)) <> 64 then
        return false;
    end if;
    target_hash := public.hash_invite_secret(trim(input_token));
    current_origin_hash := public.invite_request_fingerprint();
    select * into target_session
      from public.invite_access_sessions
     where token_hash = target_hash
       and revoked_at is null
       and last_seen_at > now() - interval '90 days'
       and expires_at > now()
       and created_at > now() - interval '365 days'
     for update;
    if not found then return false; end if;

    next_risk_flags := coalesce(target_session.risk_flags, '{}'::text[]);
    if target_session.refresh_window_started_at is null
       or target_session.refresh_window_started_at <= now() - interval '10 minutes' then
        next_window_started_at := now();
        next_refresh_count := 1;
    else
        next_window_started_at := target_session.refresh_window_started_at;
        next_refresh_count := target_session.refresh_count + 1;
    end if;
    if next_refresh_count > 60 and not ('high_refresh_rate' = any(next_risk_flags)) then
        next_risk_flags := array_append(next_risk_flags, 'high_refresh_rate');
        mark_risk := true;
    end if;
    if target_session.last_origin_hash is not null
       and target_session.last_origin_hash <> current_origin_hash
       and target_session.last_seen_at > now() - interval '5 minutes'
       and not ('rapid_origin_change' = any(next_risk_flags)) then
        next_risk_flags := array_append(next_risk_flags, 'rapid_origin_change');
        mark_risk := true;
    end if;
    update public.invite_access_sessions
       set last_seen_at = now(),
           last_origin_hash = current_origin_hash,
           refresh_window_started_at = next_window_started_at,
           refresh_count = next_refresh_count,
           risk_flags = next_risk_flags,
           risk_flagged_at = case when mark_risk then now() else risk_flagged_at end
     where id = target_session.id;
    return true;
end;
$$;

create or replace function public.has_class_record_access()
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
    headers jsonb;
    access_token text;
begin
    headers := nullif(current_setting('request.headers', true), '')::jsonb;
    access_token := coalesce(headers->>'x-class-record-access', '');
    if length(access_token) <> 64 then
        return false;
    end if;
    return exists (
        select 1
          from public.invite_access_sessions
         where token_hash = public.hash_invite_secret(access_token)
           and revoked_at is null
           and last_seen_at > now() - interval '90 days'
           and expires_at > now()
           and created_at > now() - interval '365 days'
    );
exception when others then
    return false;
end;
$$;

create or replace function public.revoke_invite_access_session(target_session_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    revoked_id uuid;
begin
    update public.invite_access_sessions
       set revoked_at = coalesce(revoked_at, now())
     where id = target_session_id
     returning id into revoked_id;
    return revoked_id is not null;
end;
$$;

create or replace function public.revoke_all_invite_access_sessions()
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    revoked_count bigint;
begin
    update public.invite_access_sessions
       set revoked_at = now()
     where revoked_at is null;
    get diagnostics revoked_count = row_count;
    return revoked_count;
end;
$$;

create or replace function public.get_invite_access_session_overview()
returns jsonb
language sql
stable
security definer
set search_path = public, extensions
as $$
    select jsonb_build_object(
        'total', count(*),
        'active', count(*) filter (where revoked_at is null and last_seen_at > now() - interval '90 days' and expires_at > now() and created_at > now() - interval '365 days'),
        'activeNormal', count(*) filter (where access_level = 'normal' and revoked_at is null and last_seen_at > now() - interval '90 days' and expires_at > now() and created_at > now() - interval '365 days'),
        'activeAdmin', count(*) filter (where access_level = 'admin' and revoked_at is null and last_seen_at > now() - interval '90 days' and expires_at > now() and created_at > now() - interval '365 days'),
        'revoked', count(*) filter (where revoked_at is not null),
        'expired', count(*) filter (where revoked_at is null and (last_seen_at <= now() - interval '90 days' or expires_at <= now() or created_at <= now() - interval '365 days')),
        'riskFlagged', count(*) filter (where cardinality(risk_flags) > 0)
    ) from public.invite_access_sessions;
$$;

create or replace function public.list_invite_access_sessions()
returns table (
    id uuid,
    created_at timestamptz,
    last_used_at timestamptz,
    expires_at timestamptz,
    revoked_at timestamptz,
    access_level text,
    risk_flags text[],
    risk_flagged_at timestamptz,
    recent_refresh_count integer
)
language sql
stable
security definer
set search_path = public, extensions
as $$
    select s.id, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at,
           s.access_level, s.risk_flags, s.risk_flagged_at,
           case when s.refresh_window_started_at > now() - interval '10 minutes' then s.refresh_count else 0 end
      from public.invite_access_sessions s
     order by s.last_seen_at desc;
$$;

create or replace function public.cleanup_invite_code_attempts()
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    deleted_count bigint;
begin
    delete from public.invite_code_attempts
     where attempted_at < now() - interval '24 hours';
    get diagnostics deleted_count = row_count;
    return deleted_count;
end;
$$;

revoke all on function public.verify_invite_code(text) from public;
grant execute on function public.verify_invite_code(text) to anon, authenticated;
revoke all on function public.invite_request_fingerprint() from public;
revoke all on function public.invite_request_fingerprint() from anon;
revoke all on function public.invite_request_fingerprint() from authenticated;
revoke all on function public.hash_invite_secret(text) from public;
revoke all on function public.hash_invite_secret(text) from anon;
revoke all on function public.hash_invite_secret(text) from authenticated;
revoke all on function public.refresh_invite_access(text) from public;
grant execute on function public.refresh_invite_access(text) to anon, authenticated;
revoke all on function public.has_class_record_access() from public;
grant execute on function public.has_class_record_access() to anon, authenticated;
revoke all on function public.has_class_record_admin_access() from public;
grant execute on function public.has_class_record_admin_access() to anon, authenticated;
revoke all on function public.revoke_invite_access_session(uuid) from public, anon, authenticated;
grant execute on function public.revoke_invite_access_session(uuid) to service_role;
revoke all on function public.revoke_all_invite_access_sessions() from public, anon, authenticated;
grant execute on function public.revoke_all_invite_access_sessions() to service_role;
revoke all on function public.get_invite_access_session_overview() from public, anon, authenticated;
grant execute on function public.get_invite_access_session_overview() to service_role;
revoke all on function public.list_invite_access_sessions() from public, anon, authenticated;
grant execute on function public.list_invite_access_sessions() to service_role;
revoke all on function public.cleanup_invite_code_attempts() from public, anon, authenticated;
grant execute on function public.cleanup_invite_code_attempts() to service_role;

-- ---------------------------------------------------------------------------
-- Content tables read by the frontend
-- ---------------------------------------------------------------------------

create table if not exists public.class_records (
    id bigint generated by default as identity primary key,
    file_name text not null unique,
    record_id text,
    record_index integer,
    record_date text,
    record_time text,
    author text,
    content text,
    importance text,
    hidden boolean not null default false,
    attachments jsonb not null default '[]'::jsonb,
    image_path text,
    raw jsonb not null default '{}'::jsonb
);

create table if not exists public.class_people (
    id text primary key,
    person_id text,
    name text,
    aliases jsonb not null default '[]'::jsonb,
    alias text,
    role text,
    subject text,
    main boolean not null default false,
    bio text,
    avatar_url text,
    raw jsonb not null default '{}'::jsonb
);

-- Keep existing installations compatible when this setup script is rerun.
alter table public.class_people
add column if not exists subject text;

alter table public.class_people
add column if not exists main boolean not null default false;

create table if not exists public.class_record_pages (
    id bigint generated by default as identity primary key,
    page text not null unique,
    start_file text,
    end_file text,
    image_path text,
    hidden boolean not null default false,
    sort_order integer,
    raw jsonb not null default '{}'::jsonb
);

create table if not exists public.class_page_messages (
    id bigint generated by default as identity primary key,
    page text not null unique,
    content text not null,
    author text,
    hidden boolean not null default false,
    raw jsonb not null default '{}'::jsonb
);

alter table public.class_page_messages
add column if not exists hidden boolean not null default false;

drop index if exists public.class_page_messages_hidden_page_idx;

create table if not exists public.class_page_supplements (
    id bigint generated by default as identity primary key,
    file_name text not null unique,
    page text not null,
    supplement_index integer not null,
    author text,
    content text not null,
    hidden boolean not null default false,
    sort_order integer,
    raw jsonb not null default '{}'::jsonb
);

drop index if exists public.class_page_supplements_page_idx;
create index if not exists class_page_supplements_page_idx
on public.class_page_supplements (page, supplement_index);

create table if not exists public.class_materials (
    id text primary key,
    material_id text,
    title text not null,
    content text not null,
    sort_order integer,
    raw jsonb not null default '{}'::jsonb
);

create table if not exists public.class_quiz_questions (
    id text primary key,
    content_key text,
    question_group text,
    question_type text,
    prompt text,
    choices jsonb not null default '[]'::jsonb,
    answer text,
    explanation text,
    image_path text,
    sort_order integer,
    raw jsonb not null default '{}'::jsonb
);

-- CREATE TABLE IF NOT EXISTS does not update an older table. Keep the
-- migration columns explicit so rerunning this setup upgrades legacy schemas.
alter table public.class_quiz_questions
add column if not exists content_key text;

alter table public.class_quiz_questions
add column if not exists question_group text;

alter table public.class_quiz_questions
add column if not exists question_type text;

alter table public.class_quiz_questions
add column if not exists prompt text;

alter table public.class_quiz_questions
add column if not exists choices jsonb not null default '[]'::jsonb;

alter table public.class_quiz_questions
add column if not exists answer text;

alter table public.class_quiz_questions
add column if not exists explanation text;

alter table public.class_quiz_questions
add column if not exists image_path text;

alter table public.class_quiz_questions
add column if not exists sort_order integer;

alter table public.class_quiz_questions
add column if not exists raw jsonb not null default '{}'::jsonb;

create table if not exists public.class_credits_page (
    id text primary key default 'main',
    title text not null default '致谢',
    sections jsonb not null default '[]'::jsonb,
    thanks jsonb not null default '[]'::jsonb,
    original_images jsonb not null default '[]'::jsonb,
    updated_at timestamptz not null default now(),
    raw jsonb not null default '{}'::jsonb,
    constraint class_credits_page_id_check check (id = 'main'),
    constraint class_credits_page_sections_array check (jsonb_typeof(sections) = 'array'),
    constraint class_credits_page_thanks_array check (jsonb_typeof(thanks) = 'array'),
    constraint class_credits_page_original_images_array check (jsonb_typeof(original_images) = 'array')
);

-- Metadata only: no object path, content, Base64, or signed URL is stored in
-- PostgreSQL. The frontend uses this row solely as a server-gated availability
-- and intrinsic-size check before it asks Storage for a short-lived URL.
create table if not exists public.class_private_assets (
    asset_key text primary key,
    width integer not null check (width > 0),
    height integer not null check (height > 0),
    updated_at timestamptz not null default now(),
    constraint class_private_assets_meal_map_only check (asset_key = 'meal-map')
);

alter table public.class_records enable row level security;
alter table public.class_people enable row level security;
alter table public.class_record_pages enable row level security;
alter table public.class_page_messages enable row level security;
alter table public.class_page_supplements enable row level security;
alter table public.class_materials enable row level security;
alter table public.class_quiz_questions enable row level security;
alter table public.class_credits_page enable row level security;
alter table public.class_private_assets enable row level security;

do $$
declare
    item record;
begin
    for item in
        select
            n.nspname as schema_name,
            c.relname as table_name,
            p.polname as policy_name
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in (
              'class_records',
              'class_people',
              'class_record_pages',
              'class_page_messages',
              'class_page_supplements',
              'class_materials',
              'class_quiz_questions',
              'class_credits_page',
              'class_private_assets'
          )
    loop
        execute format(
            'drop policy if exists %I on %I.%I',
            item.policy_name,
            item.schema_name,
            item.table_name
        );
    end loop;
end;
$$;

-- Establish a least-privilege table baseline on every rerun. RLS remains the
-- row-level guard, while grants prevent old write policies from becoming an
-- accidental write path for frontend roles.
revoke all on public.class_records from public, anon, authenticated;
revoke all on public.class_people from public, anon, authenticated;
revoke all on public.class_record_pages from public, anon, authenticated;
revoke all on public.class_page_messages from public, anon, authenticated;
revoke all on public.class_page_supplements from public, anon, authenticated;
revoke all on public.class_materials from public, anon, authenticated;
revoke all on public.class_quiz_questions from public, anon, authenticated;
revoke all on public.class_credits_page from public, anon, authenticated;
revoke all on public.class_private_assets from public, anon, authenticated;

grant select on public.class_records to anon, authenticated;
grant select on public.class_people to anon, authenticated;
grant select on public.class_record_pages to anon, authenticated;
grant select on public.class_page_messages to anon, authenticated;
grant select on public.class_page_supplements to anon, authenticated;
grant select on public.class_materials to anon, authenticated;
grant select on public.class_quiz_questions to anon, authenticated;
grant select on public.class_credits_page to anon, authenticated;
grant select on public.class_private_assets to anon, authenticated;

drop policy if exists "class_records_read" on public.class_records;
create policy "class_records_read"
on public.class_records for select
to anon, authenticated
using (public.has_class_record_access() and (hidden = false or public.has_class_record_admin_access()));

drop policy if exists "class_people_read" on public.class_people;
create policy "class_people_read"
on public.class_people for select
to anon, authenticated
using (public.has_class_record_access());

drop policy if exists "class_record_pages_read" on public.class_record_pages;
create policy "class_record_pages_read"
on public.class_record_pages for select
to anon, authenticated
using (public.has_class_record_access() and public.has_class_record_admin_access());

drop policy if exists "class_page_messages_read" on public.class_page_messages;
create policy "class_page_messages_read"
on public.class_page_messages for select
to anon, authenticated
using (public.has_class_record_access() and (not hidden or public.has_class_record_admin_access()));

drop policy if exists "class_page_supplements_read" on public.class_page_supplements;
create policy "class_page_supplements_read"
on public.class_page_supplements for select
to anon, authenticated
using (public.has_class_record_access() and (not hidden or public.has_class_record_admin_access()));

drop policy if exists "class_materials_read" on public.class_materials;
create policy "class_materials_read"
on public.class_materials for select
to anon, authenticated
using (public.has_class_record_access());

drop policy if exists "class_quiz_questions_read" on public.class_quiz_questions;
create policy "class_quiz_questions_read"
on public.class_quiz_questions for select
to anon, authenticated
using (
    public.has_class_record_access()
    and public.has_class_record_admin_access()
);

drop policy if exists "class_credits_page_read" on public.class_credits_page;
create policy "class_credits_page_read"
on public.class_credits_page for select
to anon, authenticated
using (public.has_class_record_access());

drop policy if exists "class_private_assets_read" on public.class_private_assets;
create policy "class_private_assets_read"
on public.class_private_assets for select
to anon, authenticated
using (public.has_class_record_access());

-- ---------------------------------------------------------------------------
-- Storage signed URL support
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('classrecord-private', 'classrecord-private', false)
on conflict (id) do update
set public = false;

do $$
declare
    item record;
begin
    for item in
        select
            p.polname as policy_name
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'storage'
          and c.relname = 'objects'
    loop
        execute format('drop policy if exists %I on storage.objects', item.policy_name);
    end loop;
end;
$$;

-- This project intentionally keeps exactly one policy on storage.objects.
-- PostgreSQL combines permissive policies with OR, so leaving any historical
-- SELECT policy in place could bypass the invite check. Frontend uploads are
-- not supported, so old write policies are removed as well.
create policy "classrecord_private_read"
on storage.objects for select
to anon, authenticated
using (
    bucket_id = 'classrecord-private'
    and public.has_class_record_access()
    and (
        (name ~ '^data/attachments/.+\.(png|jpe?g|webp|gif|svg|pdf|txt|zip|mp3|wav|ogg|mp4|webm)$')
        or (
            name ~ '^images/record-pages/.+\.(png|jpe?g|webp|gif|svg)$'
            and public.has_class_record_admin_access()
        )
        or (
            name ~ '^images/quiz/.+\.(png|jpe?g|webp|gif|svg)$'
            and public.has_class_record_admin_access()
        )
        or (
            name ~ '^hidden/(data/attachments/|images/record-pages/).+\.(png|jpe?g|webp|gif|svg|pdf|txt|zip|mp3|wav|ogg|mp4|webm)$'
            and public.has_class_record_admin_access()
        )
        or name = 'images/private/meal-map.png'
    )
);

-- Expose only the ordering of records the caller may already read. Scan rows,
-- image paths, hidden record names and range endpoints remain administrator-only.
create or replace function public.get_class_record_order(include_hidden boolean default false)
returns table (file_name text, page text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select r.file_name, p.page
    from public.class_records r
    cross join lateral (
        select scan.page
        from public.class_record_pages scan
        where not scan.hidden
          and r.file_name between least(nullif(scan.start_file, ''), nullif(scan.end_file, ''))
                              and greatest(nullif(scan.start_file, ''), nullif(scan.end_file, ''))
        order by scan.sort_order nulls last, scan.page
        limit 1
    ) p
    where public.has_class_record_access()
      and (not r.hidden or (include_hidden and public.has_class_record_admin_access()))
    order by r.file_name;
$$;

revoke all on function public.get_class_record_order(boolean) from public;
grant execute on function public.get_class_record_order(boolean) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
-- One database-owned business revision; invitations and sessions never advance it.
create table public.class_data_version (
    singleton boolean primary key default true check (singleton),
    revision bigint not null default 1
);
insert into public.class_data_version (singleton) values (true);
alter table public.class_data_version enable row level security;
revoke all on public.class_data_version from public, anon, authenticated;
grant select, update on public.class_data_version to service_role;

create function public.bump_class_data_version() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
    update public.class_data_version set revision = revision + 1 where singleton;
    return null;
end;
$$;
revoke all on function public.bump_class_data_version() from public, anon, authenticated;

-- Statement triggers include deletions and truncation, including direct SQL edits.
do $$
declare name text;
begin
    foreach name in array array['class_records', 'class_people', 'class_record_pages',
      'class_page_messages', 'class_page_supplements', 'class_materials',
      'class_quiz_questions', 'class_credits_page', 'class_private_assets']
    loop
        execute format('create trigger business_data_changed after insert or update or delete or truncate on public.%I for each statement execute function public.bump_class_data_version()', name);
    end loop;
end;
$$;

create function public.get_class_data_version() returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
    if public.has_class_record_access() is not true then
        raise insufficient_privilege using message = 'Valid invitation access required';
    end if;
    return (select revision::text from public.class_data_version where singleton);
end;
$$;
revoke all on function public.get_class_data_version() from public;
grant execute on function public.get_class_data_version() to anon, authenticated, service_role;
notify pgrst, 'reload schema';

-- 20261207000000_archive_identity.sql
-- Keep each installation's physical keys. The local identity ledger supplies every UUID.
alter table public.class_records
  add column archive_id uuid unique,
  add column chapter text not null default 'main' check (chapter in ('main','continuation')),
  add column source_kind text not null default 'paper' check (source_kind in ('paper','digital')),
  add column record_kind text not null default 'entry' check (record_kind in ('entry','date_entry')),
  add column within_day_order integer not null default 0 check (within_day_order >= 0),
  add column title text, add column written_date text, add column source_note text,
  add column annotation text;
alter table public.class_page_messages add column annotation text;
alter table public.class_page_supplements
  add column annotation text, add column event_date text, add column event_time text, add column importance text;

update public.class_records set annotation=raw->>'annotation' where jsonb_typeof(raw->'annotation')='string';
update public.class_page_messages set annotation=raw->>'annotation' where jsonb_typeof(raw->'annotation')='string';
update public.class_page_supplements set
  annotation=case when jsonb_typeof(raw->'annotation')='string' then raw->>'annotation' end,
  event_date=raw->>'date',event_time=raw->>'time',importance=raw->>'importance';

create function public.class_archive_date_valid(value text)
returns boolean language plpgsql immutable strict set search_path=pg_catalog,pg_temp as $$
begin
  if value !~ '^[0-9]{4}(-[0-9]{2}(-[0-9]{2})?)?$' or left(value,4)='0000' then
    return false;
  end if;
  perform left(value || '-01-01',10)::date;
  return true;
exception when invalid_datetime_format or datetime_field_overflow then return false;
end $$;
alter table public.class_records add constraint class_record_archive_dates
check (archive_id is null or (public.class_archive_date_valid(record_date::text) is distinct from false
  and public.class_archive_date_valid(written_date) is distinct from false));

do $$
declare t text;
begin
  foreach t in array array['class_people','class_materials','class_record_pages','class_page_messages','class_page_supplements'] loop
    execute format('alter table public.%I add column archive_id uuid unique',t);
  end loop;
  foreach t in array array['class_records','class_people','class_materials','class_record_pages','class_page_messages','class_page_supplements'] loop
    execute format('alter table public.%I add check (archive_id::text ~ ''^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'')',t);
  end loop;
end $$;
create index class_records_archive_event_position
on public.class_records(record_date,hidden,within_day_order)
where archive_id is not null;

-- The ordered array is the sole paper sequence. The table already grants only administrators access.
alter table public.class_record_pages add column members jsonb not null default '[]' check (jsonb_typeof(members) = 'array');

create table public.class_archive_media (
  id uuid primary key check (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  logical_name text unique, object_name text not null unique, mime text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  access_scope text not null check (access_scope in ('invite','admin')),
  credits_order integer unique check (credits_order >= 0),
  preview_name text unique, preview_sha256 text,
  check (credits_order is null or access_scope = 'admin'),
  check ((preview_name is null and preview_sha256 is null) or
    (preview_name is not null and preview_sha256 is not null and preview_sha256 ~ '^[0-9a-f]{64}$' and access_scope='admin'))
);
alter table public.class_archive_media enable row level security;
revoke all on public.class_archive_media from public, anon, authenticated;
grant select,insert,update,delete on public.class_archive_media to service_role;

create function public.class_media_readable(wanted text, allow_admin boolean)
returns boolean language sql stable security definer set search_path = public,pg_temp as $$
  select public.has_class_record_access() and exists (
    select 1 from public.class_archive_media m where (m.object_name=wanted or m.preview_name=wanted)
    and (m.access_scope='invite' or (allow_admin and public.has_class_record_admin_access()))
  )
$$;
revoke all on function public.class_media_readable(text,boolean) from public;
grant execute on function public.class_media_readable(text,boolean) to anon, authenticated, service_role;

create function public.get_class_media_location(wanted text)
returns text language sql stable security definer set search_path=public,pg_temp as $$
 select m.object_name from public.class_archive_media m where m.logical_name=wanted
 and public.class_media_readable(m.object_name,true)
$$;
revoke all on function public.get_class_media_location(text) from public;
grant execute on function public.get_class_media_location(text) to anon,authenticated,service_role;

create function public.get_class_scan_preview(wanted text)
returns text language sql stable security definer set search_path=public,pg_temp as $$
 select m.preview_name from public.class_archive_media m where m.object_name=wanted
 and public.has_class_record_access() and public.has_class_record_admin_access()
$$;
revoke all on function public.get_class_scan_preview(text) from public;
grant execute on function public.get_class_scan_preview(text) to anon,authenticated,service_role;

-- The archive bucket is served only by the request-authorizing media function.
-- A restrictive policy also fences grants from other permissive Storage policies.
drop policy if exists classrecord_private_read on storage.objects;
create policy classrecord_private_edge_only on storage.objects as restrictive for select to anon, authenticated
using (bucket_id is distinct from 'classrecord-private');

create function public.get_class_credit_attachments()
returns table(object_name text) language sql stable security definer set search_path=public,pg_temp as $$
  select m.object_name from public.class_archive_media m where m.credits_order is not null
    and public.has_class_record_access() and public.has_class_record_admin_access() order by m.credits_order
$$;
revoke all on function public.get_class_credit_attachments() from public;
grant execute on function public.get_class_credit_attachments() to anon,authenticated,service_role;

create function public.get_class_paper_members(include_hidden boolean default false)
returns table(entity_id uuid,page text,role text,"position" bigint)
language sql stable security definer set search_path=public,pg_temp as $$
  with entities as (
    select archive_id,hidden from public.class_records union all
    select archive_id,hidden from public.class_page_messages union all
    select archive_id,hidden from public.class_page_supplements
  )
  select e.archive_id,p.page,m.value->>'role',row_number() over(partition by p.page order by m.ord)
  from public.class_record_pages p
  cross join lateral jsonb_array_elements(p.members) with ordinality m(value,ord)
  join entities e on e.archive_id=(m.value->>'entity_id')::uuid
  where public.has_class_record_access() and (not e.hidden or include_hidden and public.has_class_record_admin_access())
    and (not p.hidden or include_hidden and public.has_class_record_admin_access())
  order by p.page,m.ord
$$;
revoke all on function public.get_class_paper_members(boolean) from public;
grant execute on function public.get_class_paper_members(boolean) to anon,authenticated,service_role;
create or replace function public.get_class_record_order(include_hidden boolean default false)
returns table(file_name text,page text) language sql stable security definer set search_path=public,pg_temp as $$
  select r.file_name,min(m.page) from public.get_class_paper_members(include_hidden) m
  join public.class_records r on r.archive_id=m.entity_id group by r.file_name
$$;
notify pgrst,'reload schema';

-- Expose public record fields only; physical counters are not a reader-facing identity.
revoke select on public.class_records from anon,authenticated;
grant select (file_name,record_id,record_index,record_date,record_time,author,content,importance,
 hidden,attachments,image_path,annotation,archive_id,chapter,source_kind,record_kind,within_day_order,title,written_date,source_note)
 on public.class_records to anon,authenticated;
revoke select on public.class_people,public.class_materials,public.class_record_pages,
 public.class_page_messages,public.class_page_supplements,public.class_credits_page from anon,authenticated;
grant select (id,archive_id,name,aliases,alias,role,subject,main,bio,avatar_url)
 on public.class_people to anon,authenticated;
grant select (material_id,archive_id,title,content,sort_order) on public.class_materials to anon,authenticated;
grant select (page,start_file,end_file,image_path,hidden,sort_order) on public.class_record_pages to anon,authenticated;
grant select (page,archive_id,hidden,content,author,annotation) on public.class_page_messages to anon,authenticated;
grant select (file_name,archive_id,page,supplement_index,author,content,hidden,annotation,event_date,event_time,importance,sort_order)
 on public.class_page_supplements to anon,authenticated;
grant select (id,title,sections,thanks,original_images,updated_at) on public.class_credits_page to anon,authenticated;
do $$
begin
  if to_regclass('public.class_quotes') is not null then
    execute 'revoke all on public.class_quotes from public,anon,authenticated';
  end if;
end $$;

-- 20261207001000_scoped_revisions.sql
alter table public.class_data_version add column full_revision bigint;
update public.class_data_version set full_revision=revision;
alter table public.class_data_version alter column full_revision set not null;
create function public.class_visible_projection(t text, r jsonb) returns jsonb
language sql stable set search_path=public,pg_temp as $$
  select case
    when r is null or r->>'hidden'='true' or t='class_quiz_questions'
      or (t='class_archive_media' and r->>'access_scope'='admin') then null
    when t='class_record_pages' then (
      select jsonb_agg(jsonb_build_array(r->>'page', e.id, m.value->>'role') order by m.ord)
      from jsonb_array_elements(r->'members') with ordinality m(value,ord)
      join (select archive_id as id from public.class_records where not hidden union all
            select archive_id from public.class_page_messages where not hidden union all
            select archive_id from public.class_page_supplements where not hidden) e
        on e.id=(m.value->>'entity_id')::uuid)
    else (
      select jsonb_object_agg(field.key,field.value)
      from jsonb_each(r) field
      where field.key=any(case t
        when 'class_records' then array['file_name','archive_id','record_id','record_index','record_date','record_time',
          'author','content','importance','hidden','attachments','image_path','annotation','chapter','source_kind',
          'record_kind','within_day_order','title','written_date','source_note']
        when 'class_people' then array['id','archive_id','name','aliases','alias','role','subject','main','bio','avatar_url']
        when 'class_page_messages' then array['page','archive_id','hidden','content','author','annotation']
        when 'class_page_supplements' then array['file_name','archive_id','page','supplement_index','author','content',
          'hidden','annotation','event_date','event_time','importance','sort_order']
        when 'class_materials' then array['material_id','archive_id','title','content','sort_order']
        when 'class_credits_page' then array['id','title','sections','thanks','original_images']
        when 'class_private_assets' then array['asset_key','width','height']
        when 'class_archive_media' then array['object_name','logical_name','access_scope','sha256']
        else array[]::text[] end
      )
    ) end
$$;
create function public.bump_class_scoped_revision() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare a jsonb := to_jsonb(old); b jsonb := to_jsonb(new);
begin
  if a is distinct from b then
    update public.class_data_version set full_revision=full_revision+1,revision=revision+
      (public.class_visible_projection(tg_table_name,a) is distinct from public.class_visible_projection(tg_table_name,b))::int
    where singleton;
  end if;
  return null;
end $$;
revoke all on function public.bump_class_scoped_revision() from public,anon,authenticated;
-- Publication uses row changes. Prevent TRUNCATE from silently bypassing visibility/version semantics.
create function public.class_archive_no_truncate() returns trigger language plpgsql as $$
begin raise exception 'Use row deletes to preserve archive revisions'; end $$;
do $$
declare t text;
begin
  foreach t in array array['class_records','class_people','class_record_pages','class_page_messages',
    'class_page_supplements','class_materials','class_quiz_questions','class_credits_page','class_private_assets','class_archive_media'] loop
    execute format('drop trigger if exists business_data_changed on public.%I',t);
    execute format('create trigger business_data_changed after insert or update or delete on public.%I for each row execute function public.bump_class_scoped_revision()',t);
    execute format('create trigger archive_no_truncate before truncate on public.%I for each statement execute function public.class_archive_no_truncate()',t);
  end loop;
end $$;
create function public.get_class_full_version() returns text language sql stable security definer set search_path=public,pg_temp as $$
  select full_revision::text from public.class_data_version where singleton and public.has_class_record_access() and public.has_class_record_admin_access()
$$;
revoke all on function public.get_class_full_version() from public;
grant execute on function public.get_class_full_version() to anon,authenticated,service_role;
notify pgrst,'reload schema';

-- 20261207002000_archive_publication.sql
create schema class_archive_internal;
revoke all on schema class_archive_internal from public,anon,authenticated;
grant usage on schema class_archive_internal to service_role;
create table class_archive_internal.patch_receipts (
  id uuid primary key,
  input_sha256 bytea not null,
  journal jsonb not null
);
grant select,insert on class_archive_internal.patch_receipts to service_role;

-- The receipt is committed with the patch so a lost response can be replayed safely.
create function public.apply_class_archive_patch(operation_id uuid, changes jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  item jsonb; tbl text; pk text; actual jsonb; cols text;
  patch_hash bytea := sha256(convert_to(changes::text,'UTF8'));
  receipt class_archive_internal.patch_receipts%rowtype;
  journal jsonb := '[]';
begin
  if operation_id is null or jsonb_typeof(changes) is distinct from 'array' then
    raise exception 'Invalid archive patch';
  end if;
  perform pg_advisory_xact_lock(49131,701);
  select * into receipt from class_archive_internal.patch_receipts r where r.id=operation_id;
  if found then
    if receipt.input_sha256 is distinct from patch_hash then raise exception 'Archive operation ID reused'; end if;
    return receipt.journal;
  end if;
  for item in select value from jsonb_array_elements(changes) loop
    tbl := item->>'table';
    pk := case tbl when 'class_records' then 'file_name' when 'class_page_supplements' then 'file_name'
      when 'class_record_pages' then 'page' when 'class_page_messages' then 'page'
      when 'class_people' then 'id' when 'class_materials' then 'id' when 'class_archive_media' then 'id'
      when 'class_credits_page' then 'id' when 'class_quiz_questions' then 'id' when 'class_private_assets' then 'asset_key' end;
    if pk is null or not(item ? 'before' and item ? 'after') then raise exception 'Invalid archive patch'; end if;
    execute format('select to_jsonb(t) from public.%I t where %I::text=$1 for update',tbl,pk)
      into actual using item->>'key';
    if coalesce(actual,'null'::jsonb) is distinct from item->'before' then
      raise exception 'Archive changed since review' using errcode='40001';
    end if;
    if item->'after'='null'::jsonb then
      execute format('delete from public.%I where %I::text=$1',tbl,pk) using item->>'key';
    else
      if item->'after'->>pk is distinct from item->>'key' then raise exception 'Archive key mismatch'; end if;
      select string_agg(format('%I',k),',' order by k)
        into cols from jsonb_object_keys(item->'after') k;
      if actual is null then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I,$1)',tbl,cols,cols,tbl) using item->'after';
      else
        execute format('update public.%I t set (%s)=(select %s from jsonb_populate_record(null::public.%I,$1)) where t.%I::text=$2',tbl,cols,cols,tbl,pk)
          using item->'after',item->>'key';
      end if;
    end if;
    execute format('select to_jsonb(t) from public.%I t where %I::text=$1',tbl,pk) into actual using item->>'key';
    journal := journal || jsonb_build_array(item || jsonb_build_object('after',actual));
  end loop;
  insert into class_archive_internal.patch_receipts values(operation_id,patch_hash,journal);
  return journal;
end $$;
revoke all on function public.apply_class_archive_patch(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.apply_class_archive_patch(uuid,jsonb) to service_role;
notify pgrst,'reload schema';

-- 20261207003000_archive_read_contract.sql
-- The production installation stores record_date as date. Preserve every digit
-- of the source date, with no synthetic month or day.
do $$
declare actual regtype;
begin
  select atttypid::regtype into actual from pg_attribute
    where attrelid='public.class_records'::regclass and attname='record_date' and not attisdropped;
  if actual='date'::regtype then
    alter table public.class_records alter column record_date type text
      using to_char(record_date,'YYYY-MM-DD');
  elsif actual is distinct from 'text'::regtype then
    raise exception 'Unsupported archive event date type: %', actual;
  end if;
end $$;

-- The physical file key is needed by the publisher to update legacy rows in
-- place. The read surface exposes one permanent identity and visible ranks.
create view public.class_archive_records with (security_barrier=true) as
select archive_id, record_date, record_time, author, content, importance, hidden,
  attachments, image_path, annotation, chapter, source_kind, record_kind, title,
  written_date, source_note,
  row_number() over (
    partition by record_date,hidden order by within_day_order,archive_id
  ) as visible_order
from public.class_records
where archive_id is not null and public.has_class_record_access()
  and (not hidden or public.has_class_record_admin_access());
revoke all on public.class_archive_records from public,anon,authenticated;
grant select on public.class_archive_records to anon,authenticated,service_role;

create view public.class_archive_supplements with (security_barrier=true) as
select archive_id,page,author,content,hidden,annotation,event_date,event_time,importance,
  row_number() over (partition by page,hidden order by sort_order,archive_id) as visible_order
from public.class_page_supplements
where archive_id is not null and public.has_class_record_access()
  and (not hidden or public.has_class_record_admin_access());
revoke all on public.class_archive_supplements from public,anon,authenticated;
grant select on public.class_archive_supplements to anon,authenticated,service_role;

create function public.get_class_archive_complete_order()
returns table(archive_id uuid, editorial_order integer)
language sql stable security definer set search_path=public,pg_temp as $$
  select r.archive_id,r.within_day_order from public.class_records r
  where r.archive_id is not null and public.has_class_record_access()
    and public.has_class_record_admin_access()
$$;
revoke all on function public.get_class_archive_complete_order() from public,anon,authenticated;
grant execute on function public.get_class_archive_complete_order() to anon,authenticated;

-- Keep historical filenames resolvable one at a time, and only for a record
-- visible in the chosen scope. The retired display identifiers are not read.
create function public.resolve_class_archive_file(wanted text, include_hidden boolean default false)
returns uuid language sql stable security definer set search_path=public,pg_temp as $$
  select r.archive_id from public.class_records r
  where wanted ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]+(\.json)?$'
    and r.file_name=regexp_replace(wanted,'\.json$','')||'.json'
    and include_hidden and public.has_class_record_access() and public.has_class_record_admin_access()
$$;
revoke all on function public.resolve_class_archive_file(text,boolean) from public;
grant execute on function public.resolve_class_archive_file(text,boolean) to anon,authenticated;

revoke select on public.class_records from public,anon,authenticated;
revoke select on public.class_page_supplements from public,anon,authenticated;
do $$
declare target text; fields text;
begin
  foreach target in array array['class_records','class_page_supplements'] loop
    select string_agg(quote_ident(attname),',') into fields from pg_attribute
      where attrelid=format('public.%I',target)::regclass and attnum>0 and not attisdropped;
    execute format('revoke select (%s) on public.%I from public,anon,authenticated',fields,target);
  end loop;
end $$;
revoke execute on function public.get_class_record_order(boolean) from public,anon,authenticated;
revoke execute on function public.class_visible_projection(text,jsonb) from public,anon,authenticated;

-- Existing files and receipts remain available for controlled recovery.
-- Freeze the old direct REST publisher and its previous patch entry point.
alter function public.apply_class_archive_patch(uuid,jsonb) set schema class_archive_internal;
revoke execute on function class_archive_internal.apply_class_archive_patch(uuid,jsonb) from public,anon,authenticated,service_role;

create function public.apply_class_archive_patch_v2(operation_id uuid, changes jsonb)
returns jsonb language sql volatile security definer set search_path=pg_catalog,pg_temp as $$
  select class_archive_internal.apply_class_archive_patch(operation_id,changes)
$$;
revoke all on function public.apply_class_archive_patch_v2(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.apply_class_archive_patch_v2(uuid,jsonb) to service_role;

do $$
declare target text;
begin
  foreach target in array array['class_archive_media','class_records','class_people','class_record_pages',
      'class_page_messages','class_page_supplements','class_materials','class_quiz_questions','class_private_assets','class_credits_page'] loop
    execute format('revoke insert,update,delete,truncate on public.%I from public,anon,authenticated,service_role',target);
  end loop;
end $$;

create function public.get_class_archive_write_contract()
returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select jsonb_build_object(
    'version',2,
    'date_type',(select format_type(a.atttypid,a.atttypmod) from pg_attribute a
      where a.attrelid='public.class_records'::regclass and a.attname='record_date' and not a.attisdropped),
    'file_name_unique',exists(select 1 from pg_constraint c join pg_attribute a
      on a.attrelid=c.conrelid and c.conkey=array[a.attnum]
      where c.conrelid='public.class_records'::regclass and c.contype in ('p','u') and a.attname='file_name'),
    'uuid_unique',exists(select 1 from pg_constraint c join pg_attribute a
      on a.attrelid=c.conrelid and c.conkey=array[a.attnum]
      where c.conrelid='public.class_records'::regclass and c.contype in ('p','u') and a.attname='archive_id'),
    'dates_checked',exists(select 1 from pg_constraint c
      where c.conrelid='public.class_records'::regclass and c.convalidated and c.conname='class_record_archive_dates'
        and pg_get_constraintdef(c.oid) like '%class_archive_date_valid%'),
    'legacy_writes_blocked', not exists (
      select 1 from unnest(array['class_archive_media','class_records','class_people','class_record_pages',
        'class_page_messages','class_page_supplements','class_materials','class_quiz_questions',
        'class_private_assets','class_credits_page']) target
      where has_table_privilege('service_role',format('public.%I',target),'INSERT, UPDATE, DELETE, TRUNCATE')
        or has_any_column_privilege('service_role',format('public.%I',target),'INSERT, UPDATE')
    ),
    'reader_ready',to_regclass('public.class_archive_records') is not null
      and to_regclass('public.class_archive_supplements') is not null
      and not exists (
        select 1 from unnest(array['anon','authenticated']) reader
        where has_any_column_privilege(reader,'public.class_records','SELECT')
          or has_any_column_privilege(reader,'public.class_page_supplements','SELECT')
          or has_function_privilege(reader,'public.get_class_record_order(boolean)','EXECUTE')
      )
  )
$$;
revoke all on function public.get_class_archive_write_contract() from public,anon,authenticated;
grant execute on function public.get_class_archive_write_contract() to service_role;

do $$
declare contract jsonb := public.get_class_archive_write_contract();
begin
  if not coalesce((contract->>'reader_ready')::boolean,false)
    or not coalesce((contract->>'legacy_writes_blocked')::boolean,false)
    or has_function_privilege('service_role','class_archive_internal.apply_class_archive_patch(uuid,jsonb)','EXECUTE')
  then
    raise exception 'An inherited archive read or legacy write grant remains';
  end if;
end $$;
notify pgrst,'reload schema';

-- 20261226034302_collective_annotations.sql
-- Independent of archive publication and revisions. Orphans remain available for review.
create table class_archive_internal.annotations (
  id uuid primary key default gen_random_uuid(),
  archive_id uuid not null,
  entity text not null check (entity in ('record','message','supplement')),
  session_id uuid not null,
  request_id uuid not null,
  submitted_at timestamptz not null default clock_timestamp(),
  original jsonb not null,
  body text not null check (length(body) between 1 and 2000 and body ~ '[^[:space:]　]'),
  signature text not null check (signature in ('anonymous','nickname','person')),
  person_id uuid,
  byline text not null,
  status text not null default 'pending' check (status in ('pending','published','rejected','withdrawn')),
  reviewed_at timestamptz,
  published_at timestamptz,
  history jsonb not null default '[]',
  unique(session_id,request_id),
  check ((signature='person') = (person_id is not null)),
  check ((status in ('published','withdrawn')) = (published_at is not null)),
  check ((status='pending') = (reviewed_at is null))
);
alter table class_archive_internal.annotations enable row level security;
revoke all on class_archive_internal.annotations from public,anon,authenticated,service_role;
create index annotations_rate on class_archive_internal.annotations(session_id,submitted_at);
create index annotations_read on class_archive_internal.annotations(archive_id,published_at,id)
  where status='published';

-- Count before filtering hidden rows. A collision must never rebind an existing note.
create view class_archive_internal.annotation_targets as
  select archive_id,entity,hidden,heading,content,author,count(*) over(partition by archive_id) as matches
  from (
    select archive_id,'record' as entity,hidden,concat_ws(' · ',record_date,title) as heading,content,author
      from public.class_records
    union all select archive_id,'message',hidden,page,content,author from public.class_page_messages
    union all select archive_id,'supplement',hidden,page,content,author from public.class_page_supplements
  ) targets where archive_id is not null;
revoke all on class_archive_internal.annotation_targets from public,anon,authenticated,service_role;

do $$
begin
  if exists(select 1 from class_archive_internal.annotation_targets where matches<>1) then
    raise exception 'Ambiguous archive UUID';
  end if;
end $$;

create function class_archive_internal.annotation_byline(kind text, person uuid, nickname text)
returns text language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare label text;
begin
  if kind='anonymous' and person is null and nickname is null then return '佚名'; end if;
  if kind='person' and nickname is null then
    select name into label from public.class_people where archive_id=person;
    if length(btrim(label))>0 then return label; end if;
  end if;
  if kind='nickname' and person is null and length(nickname) between 1 and 24
      and nickname ~ '[^[:space:]　]' and nickname !~ U&'[[:cntrl:]<>\200B-\200F\202A-\202E\2066-\2069]' then
    return btrim(nickname);
  end if;
  raise exception 'Invalid signature' using errcode='22023';
end $$;
revoke all on function class_archive_internal.annotation_byline from public,anon,authenticated,service_role;

-- A null target returns a single counts map, including zeros for accessible targets.
create function public.get_class_annotations(wanted uuid, include_hidden boolean)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare result jsonb;
begin
  if public.has_class_record_access() is not true or (include_hidden and public.has_class_record_admin_access() is not true) then
    raise insufficient_privilege;
  end if;
  if wanted is null then
    select coalesce(jsonb_object_agg(t.archive_id,coalesce(a.total,0)),'{}') into result
    from class_archive_internal.annotation_targets t left join (
      select archive_id,entity,count(*) as total from class_archive_internal.annotations
      where status='published' group by archive_id,entity
    ) a using(archive_id,entity)
    where t.matches=1 and (not t.hidden or include_hidden);
  else
    select (select coalesce(jsonb_agg(jsonb_build_object('id',id,'body',body,'byline',byline,
      'published_at',published_at) order by published_at,id),'[]')
      from class_archive_internal.annotations a
      where a.archive_id=t.archive_id and a.entity=t.entity and a.status='published')
    into result from class_archive_internal.annotation_targets t
    where t.archive_id=wanted and t.matches=1 and (not t.hidden or include_hidden);
  end if;
  return result;
end $$;

create function public.submit_class_annotation(wanted uuid,include_hidden boolean,request_id uuid,
  body text,signature text,person_id uuid,nickname text)
returns uuid language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  sid uuid; target text; label text; payload jsonb; saved record; receipt uuid;
begin
  if public.has_class_record_access() is not true or (include_hidden and public.has_class_record_admin_access() is not true) then
    raise insufficient_privilege;
  end if;
  -- Serialize retries and the rolling quota even across tabs.
  select id into strict sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
      and revoked_at is null and expires_at>now() for update;
  select entity into target from class_archive_internal.annotation_targets
    where archive_id=wanted and matches=1 and (not hidden or include_hidden);
  if target is null then raise insufficient_privilege; end if;
  if request_id is null or body is null or length(body) not between 1 and 2000
     or body !~ '[^[:space:]　]' then raise exception 'Invalid submission' using errcode='22023'; end if;
  payload := jsonb_build_object('body',body,'signature',signature,'person_id',person_id,'nickname',nickname);
  select a.* into saved from class_archive_internal.annotations a
    where a.session_id=sid and a.request_id=submit_class_annotation.request_id;
  if found then
    if saved.archive_id<>wanted or saved.entity<>target or saved.original-'byline'<>payload then
      raise exception 'Changed submission' using errcode='22023';
    end if;
    return saved.id;
  end if;
  label := class_archive_internal.annotation_byline(signature,person_id,nickname);
  if (select count(*) from class_archive_internal.annotations
      where session_id=sid and submitted_at>now()-interval '10 minutes') >= 5 then
    raise exception 'Submission limit' using errcode='PT429';
  end if;
  insert into class_archive_internal.annotations(archive_id,entity,session_id,request_id,original,body,signature,person_id,byline)
    values(wanted,target,sid,request_id,payload||jsonb_build_object('byline',label),body,signature,person_id,label)
    returning id into receipt;
  return receipt;
end $$;

-- Only the local service-role CLI may access these functions. Never expose a table row as a reader result.
create function public.manage_class_annotations(action text, options jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  wanted uuid := (options->>'id')::uuid;
  note class_archive_internal.annotations%rowtype;
  result jsonb; stamp timestamptz; restored integer;
begin
  if action='export' then
    return (select coalesce(jsonb_agg(a order by a.id),'[]') from class_archive_internal.annotations a);
  elsif action='restore' then
    lock table class_archive_internal.annotations in share row exclusive mode;
    insert into class_archive_internal.annotations
      select * from jsonb_populate_recordset(null::class_archive_internal.annotations,options->'rows')
      on conflict(id) do nothing;
    get diagnostics restored = row_count;
    if exists(select 1 from jsonb_array_elements(options->'rows') item
      left join class_archive_internal.annotations a on a.id=(item->>'id')::uuid
      where to_jsonb(a) is distinct from item) then raise exception 'Conflicting backup'; end if;
    return jsonb_build_object('restored',restored);
  elsif action in ('list','show') then
    select coalesce(jsonb_agg(
      (to_jsonb(a)-'session_id'-'request_id') || jsonb_build_object('record',
        jsonb_build_object('heading',t.heading,'author',t.author,'hidden',t.hidden,
          'content',case when action='show' then t.content else left(t.content,80) end))
      order by a.submitted_at,a.id),'[]') into result
    from class_archive_internal.annotations a left join class_archive_internal.annotation_targets t
      on t.archive_id=a.archive_id and t.entity=a.entity and t.matches=1
    where case when action='list' then a.status=options->>'status' else a.id=wanted end;
    return result;
  end if;
  select * into strict note from class_archive_internal.annotations where id=wanted for update;
  if action='approve' and note.status='pending' then
    if not exists(select 1 from class_archive_internal.annotation_targets t
        where t.archive_id=note.archive_id and t.entity=note.entity and matches=1) then
      raise exception 'Missing or ambiguous record';
    end if;
    if options ? 'signature' then
      note.signature := options->>'signature';
      note.person_id := (options->>'person_id')::uuid;
      note.byline := class_archive_internal.annotation_byline(note.signature,note.person_id,options->>'nickname');
    end if;
    if options ? 'body' then note.body := options->>'body'; end if;
    note.status := 'published';
  elsif action='reject' and note.status='pending' then note.status := 'rejected';
  elsif action='withdraw' and note.status='published' then note.status := 'withdrawn';
  else raise exception 'Invalid review transition';
  end if;
  if action='approve' then
    -- Preserve approval order even when two reviews share a clock tick.
    perform pg_advisory_xact_lock(49132,hashtext(note.archive_id::text));
    select greatest(clock_timestamp(),max(published_at)+interval '1 microsecond') into stamp
      from class_archive_internal.annotations where archive_id=note.archive_id;
  else
    stamp := clock_timestamp();
  end if;
  update class_archive_internal.annotations set status=note.status, reviewed_at=stamp,
    published_at=case when action='approve' then stamp else note.published_at end,
    body=note.body,signature=note.signature,person_id=note.person_id,byline=note.byline,
    history=history||jsonb_build_array(jsonb_build_object('action',action,'at',stamp,
      'body',note.body,'signature',note.signature,'person_id',note.person_id,'byline',note.byline))
    where id=wanted;
  return jsonb_build_object('id',wanted,'status',note.status);
end $$;

revoke all on function public.get_class_annotations,public.submit_class_annotation,
  public.manage_class_annotations from public,anon,authenticated,service_role;
grant execute on function public.get_class_annotations,public.submit_class_annotation to anon,authenticated;
grant execute on function public.manage_class_annotations to service_role;
notify pgrst,'reload schema';

-- 20261228001600_archive_exams.sql
-- Only a trusted compiler can supply a bank. The current bank is replaceable,
-- while each issued paper owns its immutable question, rubric and evidence snapshot.
create table class_archive_internal.exam_bank (
  singleton boolean primary key default true check (singleton),
  version uuid not null,
  rules jsonb not null,
  items jsonb not null
);
create table class_archive_internal.exam_papers (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  exam_day date unique,
  creator uuid,
  request_id uuid,
  seed uuid not null default gen_random_uuid(),
  bank_version uuid not null,
  grader integer not null default 1,
  items jsonb not null,
  unique (creator, request_id),
  check ((exam_day is null) = (creator is not null) and (creator is null) = (request_id is null))
);
create table class_archive_internal.exam_attempts (
  paper_id uuid references class_archive_internal.exam_papers,
  session_id uuid not null,
  submitted_at timestamptz not null default clock_timestamp(),
  nickname text,
  practice boolean not null,
  answers jsonb not null,
  marks jsonb not null,
  score integer not null check(score between 0 and 100),
  primary key(paper_id,session_id)
);
create index exam_attempt_rate on class_archive_internal.exam_attempts(session_id,submitted_at);
create index exam_creation_rate on class_archive_internal.exam_papers(creator,created_at) where creator is not null;
alter table class_archive_internal.exam_bank enable row level security;
alter table class_archive_internal.exam_papers enable row level security;
alter table class_archive_internal.exam_attempts enable row level security;
revoke all on class_archive_internal.exam_bank,class_archive_internal.exam_papers,
  class_archive_internal.exam_attempts from public,anon,authenticated,service_role;

create function class_archive_internal.exam_day(instant timestamptz)
returns date language sql immutable set search_path=pg_catalog,pg_temp as $$
  select (instant at time zone 'Asia/Shanghai')::date
$$;

create function class_archive_internal.exam_visible(items jsonb)
returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
  select not exists (
    select from jsonb_array_elements(items) i, jsonb_array_elements_text(i->'sources') s
    where not exists (select from public.class_records r
      where r.archive_id=s::uuid and not r.hidden and r.chapter='main'))
$$;

create function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if bank is null then
    return jsonb_build_object('records',(select jsonb_agg(jsonb_build_object(
        'id',archive_id,'archiveId',archive_id,'content',content,'recordKind',record_kind,
        'chapter',chapter,'author',coalesce(author,''),'date',coalesce(record_date,''),'hidden',hidden)
        order by archive_id) from public.class_records where not hidden and chapter='main' and archive_id is not null),
      'people',(select jsonb_agg(jsonb_build_object('id',id,'archiveId',archive_id,'name',name,
        'alias',alias,'aliases',aliases,'role',coalesce(role,'student')) order by id) from public.class_people));
  end if;
  if (select sum((r->>'points')::int*(r->>'count')::int) from jsonb_array_elements(bank->'rules') r) is distinct from 100
    or exists(select from jsonb_array_elements(bank->'rules') r where (r->>'points')::int<=0 or (r->>'count')::int<=0)
    or not class_archive_internal.exam_visible(bank->'items')
    or exists(select from jsonb_array_elements(bank->'items') i where
      not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
      or (i->'question')-array['type','prompt','body','options','people','records','start','end','steps','clues'] <> '{}')
  then raise exception 'Invalid exam bank' using errcode='22023'; end if;
  insert into class_archive_internal.exam_bank(version,rules,items)
    values ((bank->>'version')::uuid,bank->'rules',bank->'items')
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items;
  return bank->'version';
end $$;

-- A daily run and a first reader racing one another must see exactly one snapshot.
create function class_archive_internal.make_exam(owner_id uuid default null,nonce uuid default null)
returns uuid language plpgsql set search_path=pg_catalog,pg_temp as $$
declare
  d date; pid uuid; salt uuid:=gen_random_uuid(); b class_archive_internal.exam_bank;
  section jsonb; chosen jsonb; picked jsonb:='[]'; used text[]:='{}'; total integer;
begin
  if owner_id is null then
    d:=class_archive_internal.exam_day(clock_timestamp());
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
    perform pg_advisory_xact_lock(428601,d-date '2020-01-01');
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
  else
    select id into pid from class_archive_internal.exam_papers where creator=owner_id and request_id=nonce;
    if found then return pid; end if;
    if (select count(*) from class_archive_internal.exam_papers
        where creator=owner_id and created_at>clock_timestamp()-interval '1 hour')>=6
      then raise exception 'Challenge limit' using errcode='PT429'; end if;
  end if;
  select * into strict b from class_archive_internal.exam_bank;
  for section in select value from jsonb_array_elements(b.rules) loop
    total:=(section->>'count')::int;
    for chosen in
      select item from (
        select distinct on (i->>'group') i item,md5(salt::text||ordinality::text) draw
        from jsonb_array_elements(b.items) with ordinality candidates(i,ordinality)
        where i#>>'{question,type}'=section->>'type' and not (i->>'group'=any(used))
          and class_archive_internal.exam_visible(jsonb_build_array(i))
        order by i->>'group',draw
      ) pool order by draw limit total
    loop
      picked:=picked||jsonb_build_array(jsonb_set(chosen,'{question,points}',section->'points'));
      used:=array_append(used,chosen->>'group');
      total:=total-1;
    end loop;
    if total<>0 then raise exception 'Insufficient distinct exam sources' using errcode='P0002'; end if;
  end loop;
  insert into class_archive_internal.exam_papers(exam_day,creator,request_id,seed,bank_version,items)
    values(d,owner_id,nonce,salt,b.version,picked) returning id into pid;
  return pid;
end $$;

-- Version 1 uses whole-question marks. Evidence is checked against the selected
-- record's participants, never against just the reference path.
create function class_archive_internal.exam_marks_v1(items jsonb,answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; q jsonb; a jsonb; marks jsonb:='[]'; valid boolean; k integer; v text;
  steps integer; src text; dest text; seen text[]; members jsonb;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    q:=item->'question'; a:=answers->jsonb_array_length(marks);
    valid:=false;
    if a='null' then null;
    elsif q->>'type'='links' then
      steps:=(q->>'steps')::int;
      if jsonb_typeof(a)<>'array' or jsonb_array_length(a)<>2*steps-1
         or exists(select from jsonb_array_elements(a) part where jsonb_typeof(part)<>'string')
        then raise exception 'Invalid path' using errcode='22023'; end if;
      src:=q->>'start'; seen:=array[src]; valid:=true;
      for k in 0..steps-1 loop
        v:=a->>(2*k);
        dest:=case when k=steps-1 then q->>'end' else a->>(2*k+1) end;
        if v!~'^(0|[1-9][0-9]?)$' or (item->'members'->(v::int)) is null or
          not exists(select from jsonb_array_elements(q->'people') p where p->>'id'=dest)
          then raise exception 'Invalid option' using errcode='22023'; end if;
        members:=item->'members'->(v::int);
        valid:=valid and not (dest=any(seen)) and members ? src and members ? dest;
        seen:=array_append(seen,dest); src:=dest;
      end loop;
    else
      if jsonb_typeof(a)<>'string' then raise exception 'Invalid answer' using errcode='22023'; end if;
      v:=a#>>'{}';
      if length(v) not between 1 and 64 or v~'[[:cntrl:]]'
        or (q->>'type' in ('choice','judge') and (v!~'^[0-9]$' or q->'options'->(v::int) is null))
        or (q->>'type'='guess' and not exists(select from jsonb_array_elements(q->'people') p where p->>'id'=v))
        then raise exception 'Invalid option' using errcode='22023'; end if;
      valid:=case when q->>'type'='fill' then lower(btrim(v))=lower(btrim(item->>'answer'))
                  else a=item->'answer' end;
    end if;
    marks:=marks||to_jsonb(case when valid then (q->>'points')::int else 0 end);
  end loop;
  return marks;
end $$;

create function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='history' then
    return jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today),'[]'));
  elsif action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    if p.grader<>1 then raise exception 'Unsupported rubric'; end if;
    grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
    if p.exam_day is not null and not practice_mode and class_archive_internal.exam_day(clock_timestamp())<>p.exam_day
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then return result; end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  return result;
end $$;

revoke all on function class_archive_internal.exam_day, class_archive_internal.exam_visible, class_archive_internal.make_exam,
  class_archive_internal.exam_marks_v1, public.class_exam, public.manage_exam_bank
  from public,anon,authenticated,service_role;
grant execute on function public.class_exam to anon,authenticated;
grant execute on function public.manage_exam_bank to service_role;

-- Supabase Cron runs on UTC. Schedule at 16:00 UTC (00:00 in Shanghai).
-- The same protected function handles first access if a scheduled run was missed.
do $$
begin
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.schedule('class-archive-exam','0 16 * * *','select class_archive_internal.make_exam()');
  end if;
end $$;
notify pgrst,'reload schema';

-- 20261228022933_exam_pairing.sql
-- Keep v1, including unanswered historical challenges. Only new snapshots use v2.
alter table class_archive_internal.exam_papers alter column grader set default 2;

create function class_archive_internal.exam_marks_v2(items jsonb,answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; a jsonb; marks jsonb:='[]'; matches integer;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    if item#>>'{question,type}'<>'pair' or a='null' then
      marks:=marks||class_archive_internal.exam_marks_v1(jsonb_build_array(item),jsonb_build_array(a));
      continue;
    end if;
    if jsonb_typeof(a)<>'array' or jsonb_array_length(a)<>3
      or exists(select from jsonb_array_elements(a) part where jsonb_typeof(part)<>'string')
      or exists(select from jsonb_array_elements_text(a) x(id) where id<>''
        and not exists(select from jsonb_array_elements(item#>'{question,people}') p where p->>'id'=x.id))
      or exists(select from jsonb_array_elements_text(a) x(id) where id<>'' group by id having count(*)>1)
      then raise exception 'Invalid pairing' using errcode='22023'; end if;
    select count(*) into matches from generate_series(0,2) i
      where a->>i<>'' and a->>i=item->'answer'->>i;
    marks:=marks||to_jsonb((array[0,3,6,10])[1+matches]);
  end loop;
  return marks;
end $$;

revoke all on function class_archive_internal.exam_marks_v2 from public,anon,authenticated,service_role;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='history' then
    return jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today),'[]'));
  elsif action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if p.exam_day is not null and not practice_mode and class_archive_internal.exam_day(clock_timestamp())<>p.exam_day
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then return result; end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  return result;
end $$;

notify pgrst,'reload schema';

-- 20261228115249_exam_library.sql
create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='library' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    return jsonb_build_object('papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        where a.paper_id is not null or e.creator=sid
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids'))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
    return jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today),'[]'));
  elsif action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if p.exam_day is not null and not practice_mode and class_archive_internal.exam_day(clock_timestamp())<>p.exam_day
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then return result; end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  return result;
end $$;

notify pgrst,'reload schema';

-- 20261228163542_exam_review.sql
-- Session rows serialize reads, submissions, reveals and removals. No answer data in locks.
create table class_archive_internal.exam_locks (
  session_id uuid not null,
  paper_id uuid not null references class_archive_internal.exam_papers,
  kind text not null check (kind in ('review','deleted')),
  -- Preserve the original submission time for the 10-minute rate limit after deletion.
  submitted_at timestamptz,
  primary key(session_id,paper_id),
  check ((kind='deleted')=(submitted_at is not null))
);
alter table class_archive_internal.exam_locks enable row level security;
revoke all on class_archive_internal.exam_locks from public,anon,authenticated,service_role;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    return jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,a.practice,
          l.kind is not null as reviewed,
          case when e.exam_day<today and a.nickname is not null and not a.practice then
            1+(select count(*) from class_archive_internal.exam_attempts b where b.paper_id=e.id
              and b.nickname is not null and not b.practice and b.score>a.score)
          end as my_rank,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        left join class_archive_internal.exam_locks l on l.paper_id=e.id and l.session_id=sid
        where l.kind is distinct from 'deleted' and (
          a.paper_id is not null or e.creator=sid or (action='catalog' and e.exam_day<=today)
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids')))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,'reviewed',reviewed,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score,'rank',my_rank,'practice',practice) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
    return jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today),'[]'));
  elsif action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  select kind into disposition from class_archive_internal.exam_locks l
    where l.session_id=sid and l.paper_id=pid;
  if action='forget' then
    if p.exam_day is not null or payload<>'{}' then raise exception 'Invalid removal' using errcode='22023'; end if;
    if disposition is null then
      delete from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid
        returning * into attempt;
      if not found then raise exception 'No submission' using errcode='22023'; end if;
      insert into class_archive_internal.exam_locks(session_id,paper_id,kind,submitted_at)
        values(sid,pid,'deleted',attempt.submitted_at);
    end if;
    return jsonb_build_object('deleted',true);
  end if;
  if disposition='deleted' then raise exception 'Removed' using errcode='PT410'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action='reveal' then
    if p.exam_day is null or not released or payload<>'{}' or attempt.paper_id is not null
      then raise exception 'Review unavailable' using errcode='22023'; end if;
    insert into class_archive_internal.exam_locks(session_id,paper_id,kind) values(sid,pid,'review')
      on conflict do nothing;
    disposition:='review';
  end if;
  if disposition='review' and action in ('submit','practice') then
    raise exception 'Read only' using errcode='PT423';
  end if;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')+
       (select count(*) from class_archive_internal.exam_locks where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if p.exam_day is not null and not practice_mode and class_archive_internal.exam_day(clock_timestamp())<>p.exam_day
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then return result; end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if disposition='review' and p.exam_day<today then
    result:=result||jsonb_build_object('review',(select jsonb_agg(
      jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
      from jsonb_array_elements(p.items) with ordinality x(i,n)));
  elsif attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  return result;
end $$;

notify pgrst,'reload schema';

-- 20261229074303_exam_draft_forget.sql
-- Keep real submission timestamps for throttling. A discarded draft has none.
alter table class_archive_internal.exam_locks
  drop constraint exam_locks_check,
  add constraint exam_locks_check check (kind='deleted' or submitted_at is null);

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    return jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,a.practice,
          l.kind is not null as reviewed,
          case when e.exam_day<today and a.nickname is not null and not a.practice then
            1+(select count(*) from class_archive_internal.exam_attempts b where b.paper_id=e.id
              and b.nickname is not null and not b.practice and b.score>a.score)
          end as my_rank,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        left join class_archive_internal.exam_locks l on l.paper_id=e.id and l.session_id=sid
        where l.kind is distinct from 'deleted' and (
          a.paper_id is not null or e.creator=sid or (action='catalog' and e.exam_day<=today)
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids')))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,'reviewed',reviewed,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score,'rank',my_rank,'practice',practice) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
    return jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today),'[]'));
  elsif action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  select kind into disposition from class_archive_internal.exam_locks l
    where l.session_id=sid and l.paper_id=pid;
  if action='forget' then
    -- Legacy clients send {} only for submitted challenges. The session row above
    -- serializes the state check and removal with submissions from other tabs.
    if p.exam_day is not null or payload not in ('{}','{"submitted":true}','{"submitted":false}')
      then raise exception 'Invalid removal' using errcode='22023'; end if;
    if disposition is null then
      select * into attempt from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=sid;
      if found <> coalesce((payload->>'submitted')::boolean,true)
        then raise exception 'Challenge state changed' using errcode='PT409'; end if;
      if attempt.submitted_at is not null then
        delete from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
      end if;
      insert into class_archive_internal.exam_locks(session_id,paper_id,kind,submitted_at)
        values(sid,pid,'deleted',attempt.submitted_at);
    end if;
    return jsonb_build_object('deleted',true);
  end if;
  if disposition='deleted' then raise exception 'Removed' using errcode='PT410'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action='reveal' then
    if p.exam_day is null or not released or payload<>'{}' or attempt.paper_id is not null
      then raise exception 'Review unavailable' using errcode='22023'; end if;
    insert into class_archive_internal.exam_locks(session_id,paper_id,kind) values(sid,pid,'review')
      on conflict do nothing;
    disposition:='review';
  end if;
  if disposition='review' and action in ('submit','practice') then
    raise exception 'Read only' using errcode='PT423';
  end if;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')+
       (select count(*) from class_archive_internal.exam_locks where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if p.exam_day is not null and not practice_mode and class_archive_internal.exam_day(clock_timestamp())<>p.exam_day
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then return result; end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if disposition='review' and p.exam_day<today then
    result:=result||jsonb_build_object('review',(select jsonb_agg(
      jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
      from jsonb_array_elements(p.items) with ordinality x(i,n)));
  elsif attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  return result;
end $$;

notify pgrst,'reload schema';

-- 20261229151128_exam_variable_paths.sql
-- Only private frozen participants connect two people. The public question has no distance.
create function class_archive_internal.exam_marks_v3(items jsonb,answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; a jsonb; q jsonb; marks jsonb:='[]'; edge jsonb;
  src text; dest text; slot text; seen text[]; allowed text[]; reachable text[];
  k integer; d integer; points integer;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    q:=item->'question';
    if q->>'type'<>'links' then
      marks:=marks||class_archive_internal.exam_marks_v2(jsonb_build_array(item),jsonb_build_array(a));
      continue;
    end if;
    points:=0;
    if jsonb_typeof(a)='array' then
      k:=(jsonb_array_length(a)+1)/2;
      if k between 1 and 6 and jsonb_array_length(a)=2*k-1 and
         not exists(select from jsonb_array_elements(a) x where jsonb_typeof(x)<>'string') then
        select array_agg(p->>'id') into allowed from jsonb_array_elements(q->'people') p;
        src:=q->>'start'; seen:=array[src];
        for i in 0..k-1 loop
          slot:=a->>(2*i);
          dest:=case when i=k-1 then q->>'end' else a->>(2*i+1) end;
          exit when slot!~'^(0|[1-9][0-9]?)$' or dest='' or dest=any(seen) or not dest=any(allowed);
          edge:=item->'members'->(slot::int);
          exit when edge is null or not (edge ? src and edge ? dest);
          seen:=array_append(seen,dest); src:=dest;
        end loop;
        if cardinality(seen)=k+1 and src=q->>'end' then
          -- Breadth-first layers, independent of both the submitted and sample routes.
          reachable:=array[q->>'start'];
          for depth in 1..k loop
            select array_agg(distinct member) into reachable
              from jsonb_array_elements(item->'members') g,
                   jsonb_array_elements_text(g) m(member)
              where g ?| reachable and member=any(allowed);
            if src=any(reachable) then
              d:=depth;
              points:=greatest(2,10-2*(k-d));
              exit;
            end if;
          end loop;
        end if;
      end if;
    end if;
    marks:=marks||to_jsonb(points);
  end loop;
  return marks;
end $$;
revoke all on function class_archive_internal.exam_marks_v3 from public,anon,authenticated,service_role;

create or replace function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if bank is null then
    return jsonb_build_object('records',(select jsonb_agg(jsonb_build_object(
        'id',archive_id,'archiveId',archive_id,'content',content,'recordKind',record_kind,
        'chapter',chapter,'author',coalesce(author,''),'date',coalesce(record_date,''),'hidden',hidden)
        order by archive_id) from public.class_records where not hidden and chapter='main' and archive_id is not null),
      'people',(select jsonb_agg(jsonb_build_object('id',id,'archiveId',archive_id,'name',name,
        'alias',alias,'aliases',aliases,'role',coalesce(role,'student')) order by id) from public.class_people));
  end if;
  if coalesce(bank->>'grader','2') not in ('2','3')
    or exists(select from jsonb_array_elements(bank->'items') i
      where i#>>'{question,type}'='links' and
        case when bank->>'grader'='3' then
          i#>'{question,maxSteps}' is distinct from '6'::jsonb or (i->'question') ? 'steps'
          or jsonb_typeof(i->'members') is distinct from 'array'
          or jsonb_array_length(i->'members')<>jsonb_array_length(i#>'{question,records}')
          or class_archive_internal.exam_marks_v3(jsonb_build_array(i),jsonb_build_array(i->'answer'))<>'[10]'
        else (i->'question') ? 'maxSteps' or not (i->'question') ? 'steps' end)
    then raise exception 'Incompatible path rubric' using errcode='22023'; end if;
  if (select sum((r->>'points')::int*(r->>'count')::int) from jsonb_array_elements(bank->'rules') r) is distinct from 100
    or exists(select from jsonb_array_elements(bank->'rules') r where (r->>'points')::int<=0 or (r->>'count')::int<=0)
    or not class_archive_internal.exam_visible(bank->'items')
    or exists(select from jsonb_array_elements(bank->'items') i where
      not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
      or (i->'question')-array['type','prompt','body','options','people','records','start','end','steps','maxSteps','preview','clues'] <> '{}')
  then raise exception 'Invalid exam bank' using errcode='22023'; end if;
  insert into class_archive_internal.exam_bank(version,rules,items)
    values ((bank->>'version')::uuid,bank->'rules',bank->'items')
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items;
  return bank->'version';
end $$;

-- A daily run and a first reader racing one another must see exactly one snapshot.
create or replace function class_archive_internal.make_exam(owner_id uuid default null,nonce uuid default null)
returns uuid language plpgsql set search_path=pg_catalog,pg_temp as $$
declare
  d date; pid uuid; salt uuid:=gen_random_uuid(); b class_archive_internal.exam_bank;
  section jsonb; chosen jsonb; picked jsonb:='[]'; used text[]:='{}'; total integer;
begin
  if owner_id is null then
    d:=class_archive_internal.exam_day(clock_timestamp());
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
    perform pg_advisory_xact_lock(428601,d-date '2020-01-01');
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
  else
    select id into pid from class_archive_internal.exam_papers where creator=owner_id and request_id=nonce;
    if found then return pid; end if;
    if (select count(*) from class_archive_internal.exam_papers
        where creator=owner_id and created_at>clock_timestamp()-interval '1 hour')>=6
      then raise exception 'Challenge limit' using errcode='PT429'; end if;
  end if;
  select * into strict b from class_archive_internal.exam_bank;
  for section in select value from jsonb_array_elements(b.rules) loop
    total:=(section->>'count')::int;
    for chosen in
      select item from (
        select distinct on (i->>'group') i item,md5(salt::text||ordinality::text) draw
        from jsonb_array_elements(b.items) with ordinality candidates(i,ordinality)
        where i#>>'{question,type}'=section->>'type' and not (i->>'group'=any(used))
          and class_archive_internal.exam_visible(jsonb_build_array(i))
        order by i->>'group',draw
      ) pool order by draw limit total
    loop
      picked:=picked||jsonb_build_array(jsonb_set(chosen,'{question,points}',section->'points'));
      used:=array_append(used,chosen->>'group');
      total:=total-1;
    end loop;
    if total<>0 then raise exception 'Insufficient distinct exam sources' using errcode='P0002'; end if;
  end loop;
  insert into class_archive_internal.exam_papers(exam_day,creator,request_id,seed,bank_version,items,grader)
    values(d,owner_id,nonce,salt,b.version,picked,
      case when picked @> '[{"question":{"type":"links","maxSteps":6}}]' then 3 else 2 end) returning id into pid;
  return pid;
end $$;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    return jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,a.practice,
          l.kind is not null as reviewed,
          case when e.exam_day<today and a.nickname is not null and not a.practice then
            1+(select count(*) from class_archive_internal.exam_attempts b where b.paper_id=e.id
              and b.nickname is not null and not b.practice and b.score>a.score)
          end as my_rank,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        left join class_archive_internal.exam_locks l on l.paper_id=e.id and l.session_id=sid
        where l.kind is distinct from 'deleted' and (
          a.paper_id is not null or e.creator=sid or (action='catalog' and e.exam_day<=today)
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids')))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,'reviewed',reviewed,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score,'rank',my_rank,'practice',practice) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
    return jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today),'[]'));
  elsif action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  select kind into disposition from class_archive_internal.exam_locks l
    where l.session_id=sid and l.paper_id=pid;
  if action='forget' then
    -- Legacy clients send {} only for submitted challenges. The session row above
    -- serializes the state check and removal with submissions from other tabs.
    if p.exam_day is not null or payload not in ('{}','{"submitted":true}','{"submitted":false}')
      then raise exception 'Invalid removal' using errcode='22023'; end if;
    if disposition is null then
      select * into attempt from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=sid;
      if found <> coalesce((payload->>'submitted')::boolean,true)
        then raise exception 'Challenge state changed' using errcode='PT409'; end if;
      if attempt.submitted_at is not null then
        delete from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
      end if;
      insert into class_archive_internal.exam_locks(session_id,paper_id,kind,submitted_at)
        values(sid,pid,'deleted',attempt.submitted_at);
    end if;
    return jsonb_build_object('deleted',true);
  end if;
  if disposition='deleted' then raise exception 'Removed' using errcode='PT410'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action='reveal' then
    if p.exam_day is null or not released or payload<>'{}' or attempt.paper_id is not null
      then raise exception 'Review unavailable' using errcode='22023'; end if;
    insert into class_archive_internal.exam_locks(session_id,paper_id,kind) values(sid,pid,'review')
      on conflict do nothing;
    disposition:='review';
  end if;
  if disposition='review' and action in ('submit','practice') then
    raise exception 'Read only' using errcode='PT423';
  end if;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')+
       (select count(*) from class_archive_internal.exam_locks where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      when 3 then grades:=class_archive_internal.exam_marks_v3(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if p.exam_day is not null and not practice_mode and class_archive_internal.exam_day(clock_timestamp())<>p.exam_day
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then return result; end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if disposition='review' and p.exam_day<today then
    result:=result||jsonb_build_object('review',(select jsonb_agg(
      jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
      from jsonb_array_elements(p.items) with ordinality x(i,n)));
  elsif attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  return result;
end $$;

notify pgrst,'reload schema';

-- 20261230062234_exam_launch.sql
-- Existing frozen papers and scores are never rewritten. Only new draws require certification.
alter table class_archive_internal.exam_bank add column publication jsonb;

create function class_archive_internal.exam_now() returns timestamptz
language sql volatile set search_path=pg_catalog,pg_temp as $$select clock_timestamp()$$;

create function class_archive_internal.exam_active(day date, created timestamptz, today date)
returns boolean language sql immutable set search_path=pg_catalog,pg_temp as $$
  select today<date '2027-01-01' or coalesce(day>=date '2027-01-01',created>=timestamptz '2026-12-31 16:00:00+00')
$$;

create function class_archive_internal.exam_inputs() returns jsonb
language sql stable set search_path=pg_catalog,pg_temp as $$
  with snapshot as (
    select jsonb_build_object('records',(select jsonb_agg(jsonb_build_object(
        'id',archive_id,'archiveId',archive_id,'content',content,'recordKind',record_kind,
        'chapter',chapter,'author',coalesce(author,''),'date',coalesce(record_date,''),'hidden',hidden)
        order by archive_id) from public.class_records where not hidden and chapter='main' and archive_id is not null),
      'people',(select jsonb_agg(jsonb_build_object('id',id,'archiveId',archive_id,'name',name,
        'alias',alias,'aliases',aliases,'role',coalesce(role,'student')) order by id) from public.class_people)) as data
  )
  select data||jsonb_build_object('revision',encode(sha256(convert_to(data::text,'UTF8')),'hex')) from snapshot
$$;
revoke all on function class_archive_internal.exam_now(),class_archive_internal.exam_active(date,timestamptz,date),
  class_archive_internal.exam_inputs() from public,anon,authenticated,service_role;

-- Only trusted, prevalidated chunks are addressable. An unpublished version
-- never enters the draw, even if its upload is interrupted.
create table class_archive_internal.exam_pool (
  version uuid not null, batch int not null, seq int not null, kind text not null,
  grp text not null, item jsonb not null, primary key(version,batch,seq)
);
create index exam_pool_draw on class_archive_internal.exam_pool(version,kind,grp);
create table class_archive_internal.exam_batches (
  version uuid not null, batch int not null, revision text not null, digest text not null,
  sources uuid[] not null, staged_at timestamptz not null default clock_timestamp(),
  primary key(version,batch)
);
alter table class_archive_internal.exam_pool enable row level security;
alter table class_archive_internal.exam_batches enable row level security;
revoke all on class_archive_internal.exam_pool,class_archive_internal.exam_batches from public,anon,authenticated,service_role;

create function class_archive_internal.exam_normalize(v text) returns text
language sql immutable set search_path=pg_catalog,pg_temp as $$
  select lower(btrim(regexp_replace(v,U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g')))
$$;

create function class_archive_internal.exam_marks_v4(items jsonb, answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare i jsonb; a jsonb; marks jsonb:='[]'; v text;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for i in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    if i#>>'{question,type}'='fill' and a<>'null' then
      v:=a#>>'{}';
      if jsonb_typeof(a)<>'string' or octet_length(v)>32768 then raise exception 'Invalid text' using errcode='22023'; end if;
      marks:=marks||jsonb_build_array(case when class_archive_internal.exam_normalize(v)=class_archive_internal.exam_normalize(i->>'answer')
        then (i#>>'{question,points}')::int else 0 end);
    else
      marks:=marks||class_archive_internal.exam_marks_v3(jsonb_build_array(i),jsonb_build_array(a));
    end if;
  end loop;
  return marks;
end $$;

-- Find an augmenting path from each slot. At most N-1 groups can already
-- be occupied, so N distinct neighbours per type preserve every feasible match.
create function class_archive_internal.exam_assignment(v uuid, rules jsonb, salt uuid)
returns text[] language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  types text[]; choices jsonb:='{}'; matches text[]; parents int[]; queue int[];
  n int; root int; current_slot int; occupied int; cursor_pos int; k text; g text; tmp text;
begin
  select array_agg(r->>'type' order by pos,t) into types
    from jsonb_array_elements(rules) with ordinality rs(r,pos),generate_series(1,(r->>'count')::int) t;
  n:=cardinality(types);
  matches:=array_fill(null::text,array[n]);
  for k in select distinct unnest(types) loop
    choices:=choices||jsonb_build_object(k,(select jsonb_agg(grp order by rank,grp) from (
      select grp,md5(salt::text||':group:'||k||':'||grp) rank from (
        select distinct grp from class_archive_internal.exam_pool where version=v and kind=k
      ) groups order by rank,grp limit n
    ) ordered));
  end loop;
  for root in 1..n loop
    queue:=array[root]; cursor_pos:=1; parents:=array_fill(0,array[n]);
    <<search>>
    while cursor_pos<=cardinality(queue) loop
      current_slot:=queue[cursor_pos]; cursor_pos:=cursor_pos+1;
      if choices->types[current_slot]='null' then exit; end if;
      for g in select value from jsonb_array_elements_text(choices->types[current_slot]) loop
        occupied:=array_position(matches,g);
        if occupied is null then
          while current_slot<>0 loop
            tmp:=matches[current_slot]; matches[current_slot]:=g;
            g:=tmp; current_slot:=parents[current_slot];
          end loop;
          exit search;
        elsif not occupied=any(queue) then
          queue:=array_append(queue,occupied); parents[occupied]:=current_slot;
        end if;
      end loop;
    end loop;
    if matches[root] is null then raise exception 'No complete exam allocation' using errcode='22023'; end if;
  end loop;
  return matches;
end $$;
revoke all on function class_archive_internal.exam_assignment(uuid,jsonb,uuid),
  class_archive_internal.exam_normalize(text),class_archive_internal.exam_marks_v4(jsonb,jsonb)
  from public,anon,authenticated,service_role;

create or replace function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  revision text; item jsonb; q jsonb; stats jsonb; n int; groups int; item_count int;
  v uuid; part int; checksum text; actual int; previous uuid;
begin
  if bank is null then return class_archive_internal.exam_inputs(); end if;
  v:=(bank->>'version')::uuid;
  revision:=bank->>'revision';
  if v is null or revision is null or bank->>'grader' is distinct from '4'
    or jsonb_typeof(bank->'diameter') is distinct from 'number' or bank->>'seed' is null
    or bank->'rules' is distinct from '[{"type":"choice","count":8,"points":5},{"type":"judge","count":2,"points":5},{"type":"fill","count":2,"points":5},{"type":"links","count":2,"points":10},{"type":"pair","count":2,"points":10}]'::jsonb
    then raise exception 'Invalid exam version' using errcode='22023'; end if;
  if not (bank ? 'batch') then perform pg_advisory_xact_lock(49131,701); end if;
  perform pg_advisory_xact_lock(hashtextextended(v::text,415));
  if bank ? 'items' then
    part:=coalesce((bank->>'batch')::int,0);
    checksum:=encode(sha256(convert_to((bank->'items')::text,'UTF8')),'hex');
    if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part) then
      if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part
        and x.digest=checksum and x.revision=bank->>'revision') then return bank->'version'; end if;
      raise exception 'Chunk mismatch' using errcode='22023';
    end if;
    if part<0 or jsonb_typeof(bank->'items')<>'array' or jsonb_array_length(bank->'items')<1
      or exists(select from class_archive_internal.exam_bank where version=v)
      or exists(select from jsonb_array_elements(bank->'items') i where
        not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
        or i#>>'{question,type}' not in ('choice','fill','judge','links','pair')
        or (i->'question')-array['type','prompt','body','options','people','records','start','end','minSteps','maxSteps','preview','clues','extended'] <> '{}'
        or (i#>>'{question,type}' in ('choice','fill','judge') and (i->>'group' is distinct from i#>>'{sources,0}'))
        or (i#>>'{question,type}'='fill' and (octet_length(i->>'answer')>32768 or class_archive_internal.exam_normalize(i->>'answer')=''))
        or (i#>>'{question,type}' in ('choice','judge') and (i#>'{question,options}'->((i->>'answer')::int) is null or
          (select count(distinct class_archive_internal.exam_normalize(label)) from jsonb_array_elements_text(i#>'{question,options}') t(label))
          <>case when i#>>'{question,type}'='choice' then 4 else 2 end))
        or (i ? 'variants' and (i#>>'{question,type}'<>'judge' or i->>'answer'<>'1'
          or jsonb_array_length(i->'variants')<1 or position('⟦替换目标⟧' in i#>>'{question,body}')=0)))
      then raise exception 'Invalid exam batch' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(bank->'items') where value#>>'{question,type}'='links' loop
    q:=item->'question';
    n:=jsonb_array_length(q->'records');
    if item->>'group' is distinct from (q->>'start')||'/'||(q->>'end') or (q->>'start') collate "C">=(q->>'end') collate "C" or not (item ?& array['six','members']) or not (q ?& array['people','records','start','end'])
       or q->'minSteps' is distinct from '2'::jsonb or q->'maxSteps' is distinct from '6'::jsonb
       or q-array['people','records','start','end','type','minSteps','maxSteps']<>'{}'
       or q->>'start'=q->>'end'
       or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',q->>'start'),jsonb_build_object('id',q->>'end')))
       or jsonb_typeof(item->'members') is distinct from 'array'
       or exists(select from jsonb_array_elements(item->'members') g where jsonb_typeof(g)<>'array'
         or jsonb_array_length(g)<2 or exists(select from jsonb_array_elements_text(g) m(id)
           where not (q->'people' @> jsonb_build_array(jsonb_build_object('id',m.id)))))
       or n<6 or jsonb_array_length(q->'people')>11 or n>12
       or jsonb_array_length(q->'people')<>(select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)
       or exists(select from jsonb_array_elements(q->'records') r where r->>'body' is null)
       or (select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)<7
       or exists(select from jsonb_array_elements(q->'people') p where p-array['id','name']<>'{}')
       or exists(select from jsonb_array_elements(q->'records') r where r-array['number','date','body','preview']<>'{}')
       or (select count(distinct (coalesce(r->>'date',''),regexp_replace(r->>'body','\s','','g'))) from jsonb_array_elements(q->'records') r)<>n
       or (select count(distinct s) from jsonb_array_elements_text(item->'sources') s)<>n
       or jsonb_array_length(item->'sources')<>n or jsonb_array_length(item->'members')<>n
       or jsonb_array_length(item->'answer')<3 or jsonb_array_length(item->'six')<>11
       or (select count(distinct t.v) from jsonb_array_elements_text(item->'six') with ordinality t(v,j) where j%2=1)<>6
       or class_archive_internal.exam_marks_v3(jsonb_build_array(item,item),jsonb_build_array(item->'answer',item->'six'))
          is distinct from jsonb_build_array(10,greatest(2,jsonb_array_length(item->'answer')-1))
       then raise exception 'Invalid six-step evidence' using errcode='22023'; end if;
  end loop;

    insert into class_archive_internal.exam_batches(version,batch,revision,digest,sources)
      select v,part,bank->>'revision',checksum,array_agg(distinct src::uuid)
      from jsonb_array_elements(bank->'items') i, jsonb_array_elements_text(i->'sources') s(src);
    insert into class_archive_internal.exam_pool(version,batch,seq,kind,grp,item)
      select v,part,pos,i#>>'{question,type}',i->>'group',i
      from jsonb_array_elements(bank->'items') with ordinality t(i,pos);
    if bank ? 'batch' then return bank->'version'; end if;
  end if;
  perform pg_advisory_xact_lock(49131,701);
  if revision is distinct from (class_archive_internal.exam_inputs()->>'revision') then
    raise exception 'Exam source changed' using errcode='40001'; end if;
  select version into previous from class_archive_internal.exam_bank;
  if previous=v then return bank->'version'; end if;
  if not (select count(*)=coalesce((bank->>'batches')::int,1) and min(batch)=0 and max(batch)=count(*)-1
      and bool_and(x.revision=bank->>'revision') from class_archive_internal.exam_batches x where version=v)
    or exists(select from (select distinct unnest(sources) id from class_archive_internal.exam_batches where version=v) s
      where not exists(select from public.class_records r where r.archive_id=s.id and not r.hidden and r.chapter='main'))
    then raise exception 'Incomplete or stale exam source' using errcode='22023'; end if;
  select count(*) into actual from class_archive_internal.exam_pool where version=v;
  if actual<>coalesce((bank->>'total')::int,jsonb_array_length(bank->'items')) then
    raise exception 'Incomplete exam bank' using errcode='22023'; end if;
  select count(*),count(distinct grp) into item_count,groups from class_archive_internal.exam_pool where version=v and kind='links';
  if groups<6 then raise exception 'Insufficient distinct routes'; end if;
  perform class_archive_internal.exam_assignment(v,bank->'rules',v);
  stats:=jsonb_build_object('revision',revision,'generated',clock_timestamp(),'diameter',bank->'diameter',
    'seed',bank->'seed','six',item_count,'pending',false,'groups',groups,
    'counts',(select jsonb_object_agg(kind,total) from (select kind,count(*) total from class_archive_internal.exam_pool where version=v group by 1) c),
    'distances',(select jsonb_object_agg(d,total) from (select (jsonb_array_length(pool.item->'answer')+1)/2 d,count(*) total
      from class_archive_internal.exam_pool pool where version=v and kind='links' group by 1) c));
  begin
    insert into class_archive_internal.exam_bank(version,rules,items,publication)
    values (v,bank->'rules','[]',stats)
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items,publication=excluded.publication;
    -- Keep the previous bank and recent interrupted uploads. Frozen papers own their items.
    with expired as (delete from class_archive_internal.exam_batches x where x.version<>v and x.version<>previous
      and x.staged_at<clock_timestamp()-interval '1 day' returning x.version,x.batch)
    delete from class_archive_internal.exam_pool p using expired e where p.version=e.version and p.batch=e.batch;
  exception when others then
    raise exception 'Exam installation failed' using errcode='P7112';
  end;
  return bank->'version';
end $$;

-- Service-only publication. The same patch function supplies the prospective
-- snapshot and the committed receipt. The rehearsal subtransaction always aborts.
create function public.publish_exam_archive(action text, operation_id uuid default null, changes jsonb default '[]',
    expected text default null, candidate jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  before_revision text; source jsonb; response jsonb; journal jsonb; changed boolean; pending boolean:=false;
begin
  if action='status' then
    return (select jsonb_build_object('version',version,'current',class_archive_internal.exam_inputs()->>'revision')
      ||coalesce(publication,'{"pending":true}') from class_archive_internal.exam_bank);
  end if;
  if operation_id is null or action not in ('prepare','validate','apply') or action is null then
    raise exception 'Invalid publication'; end if;
  perform pg_advisory_xact_lock(49131,701);
  if exists(select from class_archive_internal.patch_receipts where id=operation_id) then
    journal:=class_archive_internal.apply_class_archive_patch(operation_id,changes);
    return jsonb_build_object('journal',journal,'pending',coalesce((select (publication->>'pending')::boolean from class_archive_internal.exam_bank),false));
  end if;
  before_revision:=class_archive_internal.exam_inputs()->>'revision';
  if action<>'prepare' and before_revision is distinct from expected then
    raise exception 'Archive changed since preparation' using errcode='40001'; end if;
  begin
    journal:=class_archive_internal.apply_class_archive_patch(operation_id,changes);
    source:=class_archive_internal.exam_inputs();
    changed:=before_revision<>source->>'revision';
    if action='prepare' then
      response:=jsonb_build_object('expected',before_revision,'input',case when changed then source end);
    else
      if changed is distinct from (candidate is not null) or
         (changed and (candidate->>'revision') is distinct from (source->>'revision')) then
        raise exception 'Unmatched exam bank' using errcode='40001'; end if;
      if changed then
        begin
          perform public.manage_exam_bank(candidate);
        exception when sqlstate 'P7112' then
          if action='validate' then raise; end if;
          update class_archive_internal.exam_bank
            set publication=coalesce(publication,'{}')||jsonb_build_object('pending',true,'failedAt',clock_timestamp());
          pending:=true;
        end;
      end if;
      response:=jsonb_build_object('journal',journal,'pending',pending);
    end if;
    if action<>'apply' then raise exception using errcode='P7111',message='Rehearsal'; end if;
  exception when sqlstate 'P7111' then
    if response is null then raise; end if;
  end;
  return response;
end $$;
revoke all on function public.publish_exam_archive(text,uuid,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.publish_exam_archive(text,uuid,jsonb,text,jsonb) to service_role;

create function class_archive_internal.exam_draw(v uuid,rules jsonb,salt uuid)
returns jsonb language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  allocation text[]; slot int:=0; alternative text;
  section jsonb; chosen jsonb; picked jsonb:='[]';
begin
  allocation:=class_archive_internal.exam_assignment(v,rules,salt);
  for section in select value from jsonb_array_elements(rules) loop
    for idx in 1..(section->>'count')::int loop
      slot:=slot+1;
      select p.item into strict chosen from class_archive_internal.exam_pool p
        where p.version=v and p.kind=section->>'type' and p.grp=allocation[slot]
        order by md5(salt::text||':variant:'||p.grp||':'||p.batch||':'||p.seq) limit 1;
      if chosen ? 'variants' then
        select value into strict alternative from jsonb_array_elements_text(chosen->'variants')
          order by md5(salt::text||':statement:'||value) limit 1;
        chosen:=jsonb_set(chosen-'variants','{question}',replace((chosen->'question')::text,'⟦替换目标⟧',
            substr(to_jsonb(alternative)::text,2,length(to_jsonb(alternative)::text)-2))::jsonb);
      end if;
      picked:=picked||jsonb_build_array(jsonb_set(chosen,'{question,points}',section->'points'));
    end loop;
  end loop;
  return picked;
end $$;
revoke all on function class_archive_internal.exam_draw(uuid,jsonb,uuid) from public,anon,authenticated,service_role;

-- A daily run and a first reader racing one another must see exactly one snapshot.
create or replace function class_archive_internal.make_exam(owner_id uuid default null,nonce uuid default null)
returns uuid language plpgsql set search_path=pg_catalog,pg_temp as $$
declare
  d date; pid uuid; salt uuid:=gen_random_uuid(); b class_archive_internal.exam_bank;
  picked jsonb;
begin
  perform pg_advisory_xact_lock_shared(49131,701);
  if owner_id is null then
    d:=class_archive_internal.exam_day(class_archive_internal.exam_now());
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
    perform pg_advisory_xact_lock(428601,d-date '2020-01-01');
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
  else
    select id into pid from class_archive_internal.exam_papers where creator=owner_id and request_id=nonce;
    if found then return pid; end if;
    if (select count(*) from class_archive_internal.exam_papers
        where creator=owner_id and created_at>clock_timestamp()-interval '1 hour')>=6
      then raise exception 'Challenge limit' using errcode='PT429'; end if;
  end if;
  select * into strict b from class_archive_internal.exam_bank;
  if b.publication->>'revision' is distinct from (class_archive_internal.exam_inputs()->>'revision')
    or (b.publication->>'pending')::boolean
    then raise exception 'Exam bank pending' using errcode='P0002'; end if;
  picked:=class_archive_internal.exam_draw(b.version,b.rules,salt);
  if not class_archive_internal.exam_visible(picked) then raise exception 'Paper withdrawn' using errcode='P0002'; end if;
  insert into class_archive_internal.exam_papers(exam_day,creator,request_id,seed,bank_version,items,grader,created_at)
    values(d,owner_id,nonce,salt,b.version,picked,
      4,class_archive_internal.exam_now()) returning id into pid;
  return pid;
end $$;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget','clock')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>(case when action in ('submit','practice') then 131072 else 16384 end)
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock_shared(49131,701);
  today:=class_archive_internal.exam_day(class_archive_internal.exam_now());
  if action='clock' then
    return jsonb_build_object('live',today>=date '2027-01-01','launch',today=date '2026-12-31','midnight',
      ceil(extract(epoch from (((today+1)::timestamp at time zone 'Asia/Shanghai')-class_archive_internal.exam_now()))*1000));
  end if;
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    result:=jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,a.practice,
          l.kind is not null as reviewed,
          case when e.exam_day<today and a.nickname is not null and not a.practice then
            1+(select count(*) from class_archive_internal.exam_attempts b where b.paper_id=e.id
              and b.nickname is not null and not b.practice and b.score>a.score)
          end as my_rank,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        left join class_archive_internal.exam_locks l on l.paper_id=e.id and l.session_id=sid
        where class_archive_internal.exam_active(e.exam_day,e.created_at,today) and l.kind is distinct from 'deleted' and (
          a.paper_id is not null or e.creator=sid or (action='catalog' and e.exam_day<=today)
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids')))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,'reviewed',reviewed,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score,'rank',my_rank,'practice',practice) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
    result:=jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today and class_archive_internal.exam_active(e.exam_day,e.created_at,today)),'[]'));
  end if;
  if result is not null then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
  if action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_active(p.exam_day,p.created_at,today) then
    raise exception 'Retired paper' using errcode='PT410'; end if;
  select kind into disposition from class_archive_internal.exam_locks l
    where l.session_id=sid and l.paper_id=pid;
  if action='forget' then
    -- Legacy clients send {} only for submitted challenges. The session row above
    -- serializes the state check and removal with submissions from other tabs.
    if p.exam_day is not null or payload not in ('{}','{"submitted":true}','{"submitted":false}')
      then raise exception 'Invalid removal' using errcode='22023'; end if;
    if disposition is null then
      select * into attempt from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=sid;
      if found <> coalesce((payload->>'submitted')::boolean,true)
        then raise exception 'Challenge state changed' using errcode='PT409'; end if;
      if attempt.submitted_at is not null then
        delete from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
      end if;
      insert into class_archive_internal.exam_locks(session_id,paper_id,kind,submitted_at)
        values(sid,pid,'deleted',attempt.submitted_at);
    end if;
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return jsonb_build_object('deleted',true);
  end if;
  if disposition='deleted' then raise exception 'Removed' using errcode='PT410'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action='reveal' then
    if p.exam_day is null or not released or payload<>'{}' or attempt.paper_id is not null
      then raise exception 'Review unavailable' using errcode='22023'; end if;
    insert into class_archive_internal.exam_locks(session_id,paper_id,kind) values(sid,pid,'review')
      on conflict do nothing;
    disposition:='review';
  end if;
  if disposition='review' and action in ('submit','practice') then
    raise exception 'Read only' using errcode='PT423';
  end if;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')+
       (select count(*) from class_archive_internal.exam_locks where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      when 4 then grades:=class_archive_internal.exam_marks_v4(p.items,payload->'answers');
      when 3 then grades:=class_archive_internal.exam_marks_v3(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if disposition='review' and p.exam_day<today then
    result:=result||jsonb_build_object('review',(select jsonb_agg(
      jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
      from jsonb_array_elements(p.items) with ordinality x(i,n)));
  elsif attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
  return result;
end $$;

notify pgrst,'reload schema';

-- 20261230163500_exam_routes.sql
-- V5. An edge is a clique of people marked in one document. Any shortest
-- path that reused a document could be shortened by crossing its clique once.
create function class_archive_internal.exam_distances(edges jsonb, origin text)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  visited jsonb:=jsonb_build_object(origin,0); frontier text[]:=array[origin]; depth int:=0;
begin
  loop
    select array_agg(distinct id) into frontier
    from jsonb_array_elements(edges) e, jsonb_array_elements_text(e) m(id)
    where e ?| frontier and not visited ? id;
    exit when frontier is null;
    depth:=depth+1;
    visited:=visited||(select jsonb_object_agg(id,depth) from unnest(frontier) t(id));
  end loop;
  return visited;
end $$;

-- Count only complete paths. Witnesses may be longer than the paper limit.
create function class_archive_internal.exam_hops(item jsonb, a jsonb)
returns int language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  q jsonb:=item->'question'; k int; src text:=q->>'start'; dest text; slot text;
  seen text[]:=array[src]; used text[]:='{}'; doc text; edge jsonb;
begin
  if jsonb_typeof(a) is distinct from 'array' then return 0; end if;
  k:=(jsonb_array_length(a)+1)/2;
  if k<2 or k>jsonb_array_length(item->'sources') or jsonb_array_length(a)<>2*k-1
    or exists(select from jsonb_array_elements(a) x where jsonb_typeof(x)<>'string')
    then return 0; end if;
  for i in 0..k-1 loop
    slot:=a->>(2*i);
    dest:=case when i=k-1 then q->>'end' else a->>(2*i+1) end;
    if slot!~'^(0|[1-9][0-9]{0,8})$' or dest='' or dest=any(seen)
       or (i<k-1 and dest=q->>'end') or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',dest)))
       then return 0; end if;
    doc:=item->'sources'->>(slot::int);
    edge:=item->'members'->(slot::int);
    if doc is null or doc=any(used) or edge is null or not (edge ? src and edge ? dest) then return 0; end if;
    seen:=array_append(seen,dest); used:=array_append(used,doc); src:=dest;
  end loop;
  return k;
end $$;

create function class_archive_internal.exam_marks_v5(items jsonb, answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; a jsonb; marks jsonb:='[]'; q jsonb; d int; k int; points int;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    q:=item->'question';
    if q->>'type'<>'links' then
      marks:=marks||class_archive_internal.exam_marks_v4(jsonb_build_array(item),jsonb_build_array(a));
      continue;
    end if;
    points:=0;
    k:=class_archive_internal.exam_hops(item,a);
    if k between 2 and (q->>'maxSteps')::int then
      d:=(class_archive_internal.exam_distances(item->'members',q->>'start')->>(q->>'end'))::int;
      if d between 2 and k then points:=greatest(2,10-2*(k-d)); end if;
    end if;
    marks:=marks||to_jsonb(points);
  end loop;
  return marks;
end $$;

create function class_archive_internal.exam_routes_valid(item jsonb)
returns boolean language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  q jsonb:=item->'question'; route jsonb; d int;
  first_step boolean:=false; last_step boolean:=false; docs text[]:='{}'; people text[]:=array[q->>'start',q->>'end'];
begin
  d:=(class_archive_internal.exam_distances(item->'members',q->>'start')->>(q->>'end'))::int;
  if d is null or d<2 or d>(q->>'maxSteps')::int or to_jsonb(d) is distinct from item->'distance'
    or class_archive_internal.exam_hops(item,item->'answer')<>d
    or jsonb_typeof(item->'paths') is distinct from 'array' then return false; end if;
  for route in select value from jsonb_array_elements(jsonb_build_array(item->'answer')||(item->'paths')) loop
    if class_archive_internal.exam_hops(item,route)=0 then return false; end if;
    first_step:=first_step or route->>1<>item->'answer'->>1;
    last_step:=last_step or route->>(-2)<>item->'answer'->>(-2);
    for i in 0..jsonb_array_length(route)-1 loop
      if i%2=0 then docs:=array_append(docs,route->>i);
      else people:=array_append(people,route->>i); end if;
    end loop;
  end loop;
  return first_step and last_step and (select count(distinct id) from unnest(docs) t(id))=jsonb_array_length(item->'sources')
    and (select count(distinct id) from unnest(people) t(id))=jsonb_array_length(q->'people');
end $$;

-- The service compiler projects visible person markers once, including records
-- unused in any panel. Check the complete graph against all staged panels.
create function class_archive_internal.exam_network_valid(v uuid, bank jsonb)
returns boolean language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  incidence jsonb:=bank->'incidence'; edges jsonb; origin text; distances jsonb;
  diameter int:=0; network jsonb:='{}';
begin
  if jsonb_typeof(incidence) is distinct from 'object' or exists(
    select from jsonb_each(incidence) e(id,ids)
    left join public.class_records r on r.archive_id=e.id::uuid and not r.hidden and r.chapter='main'
    where r.archive_id is null or jsonb_typeof(ids)<>'array'
      or exists(select from jsonb_array_elements_text(ids) m(person)
        where not exists(select from public.class_people p where p.id=m.person
          and (strpos(r.content,'person:'||p.id||'|')>0 or strpos(r.content,'person:'||p.archive_id::text||'|')>0))))
  then return false; end if;
  select jsonb_agg(value) into edges from jsonb_each(incidence) where jsonb_array_length(value)>1;
  for origin in select distinct id from jsonb_array_elements(edges) e,jsonb_array_elements_text(e) t(id) loop
    distances:=class_archive_internal.exam_distances(edges,origin);
    diameter:=greatest(diameter,(select max(value::int) from jsonb_each_text(distances)));
    network:=network||jsonb_build_object(origin,distances);
  end loop;
  return diameter>=2 and to_jsonb(diameter)=bank->'diameter' and not exists(
    select from class_archive_internal.exam_pool pool where version=v and kind='links' and (
      item#>'{question,distinctRecords}' is distinct from 'true'::jsonb
      or item#>'{question,maxSteps}' is distinct from to_jsonb(diameter)
      or item->'distance' is distinct from network->(item#>>'{question,start}')->(item#>>'{question,end}')
      or exists(select from jsonb_array_elements_text(item->'sources') with ordinality s(id,idx)
        where not coalesce(incidence->s.id @> (item->'members'->(idx::int-1)),false)
          or exists(select from jsonb_array_elements_text(incidence->s.id) t(pid)
            where item#>'{question,people}' @> jsonb_build_array(jsonb_build_object('id',pid))
              and not (item->'members'->(idx::int-1) ? pid)))
    ));
end $$;

revoke all on function class_archive_internal.exam_hops(jsonb,jsonb),class_archive_internal.exam_distances(jsonb,text),
  class_archive_internal.exam_routes_valid(jsonb),class_archive_internal.exam_network_valid(uuid,jsonb),
  class_archive_internal.exam_marks_v5(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  revision text; item jsonb; q jsonb; stats jsonb; n int; groups int; item_count int;
  v uuid; part int; checksum text; actual int; previous uuid;
begin
  if bank is null then return class_archive_internal.exam_inputs(); end if;
  v:=(bank->>'version')::uuid;
  revision:=bank->>'revision';
  if v is null or revision is null or bank->>'grader' is distinct from '5' or bank->'certification' is distinct from '1'::jsonb
    or jsonb_typeof(bank->'diameter') is distinct from 'number' or bank->>'seed' is null
    or bank->'rules' is distinct from '[{"type":"choice","count":8,"points":5},{"type":"judge","count":2,"points":5},{"type":"fill","count":2,"points":5},{"type":"links","count":2,"points":10},{"type":"pair","count":2,"points":10}]'::jsonb
    then raise exception 'Invalid exam version' using errcode='22023'; end if;
  if not (bank ? 'batch') then perform pg_advisory_xact_lock(49131,701); end if;
  perform pg_advisory_xact_lock(hashtextextended(v::text,415));
  if bank ? 'items' then
    part:=coalesce((bank->>'batch')::int,0);
    checksum:=encode(sha256(convert_to((bank->'items')::text,'UTF8')),'hex');
    if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part) then
      if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part
        and x.digest=checksum and x.revision=bank->>'revision') then return bank->'version'; end if;
      raise exception 'Chunk mismatch' using errcode='22023';
    end if;
    if part<0 or jsonb_typeof(bank->'items')<>'array' or jsonb_array_length(bank->'items')<1
      or exists(select from class_archive_internal.exam_bank where version=v)
      or exists(select from jsonb_array_elements(bank->'items') i where
        not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
        or i#>>'{question,type}' not in ('choice','fill','judge','links','pair')
        or (i->'question')-array['type','prompt','body','options','people','records','start','end','minSteps','maxSteps','preview','clues','extended','distinctRecords'] <> '{}'
        or (i#>>'{question,type}' in ('choice','fill','judge') and (i->>'group' is distinct from i#>>'{sources,0}'))
        or (i#>>'{question,type}'='fill' and (octet_length(i->>'answer')>32768 or class_archive_internal.exam_normalize(i->>'answer')=''))
        or (i#>>'{question,type}' in ('choice','judge') and (i#>'{question,options}'->((i->>'answer')::int) is null or
          (select count(distinct class_archive_internal.exam_normalize(label)) from jsonb_array_elements_text(i#>'{question,options}') t(label))
          <>case when i#>>'{question,type}'='choice' then 4 else 2 end))
        or (i ? 'variants' and (i#>>'{question,type}'<>'judge' or i->>'answer'<>'1'
          or jsonb_array_length(i->'variants')<1 or position('⟦替换目标⟧' in i#>>'{question,body}')=0)))
      then raise exception 'Invalid exam batch' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(bank->'items') where value#>>'{question,type}'='links' loop
    q:=item->'question';
    n:=jsonb_array_length(q->'records');
    if item->>'group' is distinct from (q->>'start')||'/'||(q->>'end') or (q->>'start') collate "C">=(q->>'end') collate "C" or not (item ?& array['paths','distance','members']) or not (q ?& array['people','records','start','end'])
       or q->'minSteps' is distinct from '2'::jsonb or q->'maxSteps' is distinct from bank->'diameter' or q->'distinctRecords' is distinct from 'true'::jsonb
       or q-array['people','records','start','end','type','minSteps','maxSteps','distinctRecords']<>'{}'
       or q->>'start'=q->>'end'
       or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',q->>'start'),jsonb_build_object('id',q->>'end')))
       or jsonb_typeof(item->'members') is distinct from 'array'
       or exists(select from jsonb_array_elements(item->'members') g where jsonb_typeof(g)<>'array'
         or jsonb_array_length(g)<2 or exists(select from jsonb_array_elements_text(g) m(id)
           where not (q->'people' @> jsonb_build_array(jsonb_build_object('id',m.id)))))
       or n<2
       or jsonb_array_length(q->'people')<>(select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)
       or exists(select from jsonb_array_elements(q->'records') r where r->>'body' is null)
       or (select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)<4
       or exists(select from jsonb_array_elements(q->'people') p where p-array['id','name']<>'{}')
       or exists(select from jsonb_array_elements(q->'records') r where r-array['number','date','body','preview']<>'{}')
       or (select count(distinct (coalesce(r->>'date',''),regexp_replace(r->>'body','\s','','g'))) from jsonb_array_elements(q->'records') r)<>n
       or (select count(distinct s) from jsonb_array_elements_text(item->'sources') s)<>n
       or jsonb_array_length(item->'sources')<>n or jsonb_array_length(item->'members')<>n
       or class_archive_internal.exam_routes_valid(item) is not true
       then raise exception 'Invalid route evidence' using errcode='22023'; end if;
  end loop;

    insert into class_archive_internal.exam_batches(version,batch,revision,digest,sources)
      select v,part,bank->>'revision',checksum,array_agg(distinct src::uuid)
      from jsonb_array_elements(bank->'items') i, jsonb_array_elements_text(i->'sources') s(src);
    insert into class_archive_internal.exam_pool(version,batch,seq,kind,grp,item)
      select v,part,pos,i#>>'{question,type}',i->>'group',i
      from jsonb_array_elements(bank->'items') with ordinality t(i,pos);
    if bank ? 'batch' then return bank->'version'; end if;
  end if;
  perform pg_advisory_xact_lock(49131,701);
  if revision is distinct from (class_archive_internal.exam_inputs()->>'revision') then
    raise exception 'Exam source changed' using errcode='40001'; end if;
  select version into previous from class_archive_internal.exam_bank;
  if previous=v then return bank->'version'; end if;
  if not (select count(*)=coalesce((bank->>'batches')::int,1) and min(batch)=0 and max(batch)=count(*)-1
      and bool_and(x.revision=bank->>'revision') from class_archive_internal.exam_batches x where version=v)
    or exists(select from (select distinct unnest(sources) id from class_archive_internal.exam_batches where version=v) s
      where not exists(select from public.class_records r where r.archive_id=s.id and not r.hidden and r.chapter='main'))
    then raise exception 'Incomplete or stale exam source' using errcode='22023'; end if;
  select count(*) into actual from class_archive_internal.exam_pool where version=v;
  if actual<>coalesce((bank->>'total')::int,jsonb_array_length(bank->'items')) then
    raise exception 'Incomplete exam bank' using errcode='22023'; end if;
  select count(*),count(distinct grp) into item_count,groups from class_archive_internal.exam_pool where version=v and kind='links';
  if class_archive_internal.exam_network_valid(v,bank) is not true then
    raise exception 'Invalid source graph or distances' using errcode='22023'; end if;
  if groups<2 then raise exception 'Insufficient distinct routes'; end if;
  perform class_archive_internal.exam_assignment(v,bank->'rules',v);
  stats:=jsonb_build_object('revision',revision,'generated',clock_timestamp(),'diameter',bank->'diameter',
    'seed',bank->'seed','certified',item_count,'certification',1,'grader',5,'pending',false,'groups',groups,
    'counts',(select jsonb_object_agg(kind,total) from (select kind,count(*) total from class_archive_internal.exam_pool where version=v group by 1) c),
    'distances',(select jsonb_object_agg(d,total) from (select (jsonb_array_length(pool.item->'answer')+1)/2 d,count(*) total
      from class_archive_internal.exam_pool pool where version=v and kind='links' group by 1) c));
  begin
    insert into class_archive_internal.exam_bank(version,rules,items,publication)
    values (v,bank->'rules','[]',stats)
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items,publication=excluded.publication;
    -- Keep the previous bank and recent interrupted uploads. Frozen papers own their items.
    with expired as (delete from class_archive_internal.exam_batches x where x.version<>v and x.version<>previous
      and x.staged_at<clock_timestamp()-interval '1 day' returning x.version,x.batch)
    delete from class_archive_internal.exam_pool p using expired e where p.version=e.version and p.batch=e.batch;
  exception when others then
    raise exception 'Exam installation failed' using errcode='P7112';
  end;
  return bank->'version';
end $$;

-- A daily run and a first reader racing one another must see exactly one snapshot.
create or replace function class_archive_internal.make_exam(owner_id uuid default null,nonce uuid default null)
returns uuid language plpgsql set search_path=pg_catalog,pg_temp as $$
declare
  d date; pid uuid; salt uuid:=gen_random_uuid(); b class_archive_internal.exam_bank;
  picked jsonb;
begin
  perform pg_advisory_xact_lock_shared(49131,701);
  if owner_id is null then
    d:=class_archive_internal.exam_day(class_archive_internal.exam_now());
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
    perform pg_advisory_xact_lock(428601,d-date '2020-01-01');
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
  else
    select id into pid from class_archive_internal.exam_papers where creator=owner_id and request_id=nonce;
    if found then return pid; end if;
    if (select count(*) from class_archive_internal.exam_papers
        where creator=owner_id and created_at>clock_timestamp()-interval '1 hour')>=6
      then raise exception 'Challenge limit' using errcode='PT429'; end if;
  end if;
  select * into strict b from class_archive_internal.exam_bank;
  if b.publication->>'revision' is distinct from (class_archive_internal.exam_inputs()->>'revision')
    or (b.publication->>'pending')::boolean
    then raise exception 'Exam bank pending' using errcode='P0002'; end if;
  picked:=class_archive_internal.exam_draw(b.version,b.rules,salt);
  if not class_archive_internal.exam_visible(picked) then raise exception 'Paper withdrawn' using errcode='P0002'; end if;
  insert into class_archive_internal.exam_papers(exam_day,creator,request_id,seed,bank_version,items,grader,created_at)
    values(d,owner_id,nonce,salt,b.version,picked,
      coalesce((b.publication->>'grader')::int,4),class_archive_internal.exam_now()) returning id into pid;
  return pid;
end $$;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget','clock')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>(case when action in ('submit','practice') then 131072 else 16384 end)
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock_shared(49131,701);
  today:=class_archive_internal.exam_day(class_archive_internal.exam_now());
  if action='clock' then
    return jsonb_build_object('live',today>=date '2027-01-01','launch',today=date '2026-12-31','midnight',
      ceil(extract(epoch from (((today+1)::timestamp at time zone 'Asia/Shanghai')-class_archive_internal.exam_now()))*1000));
  end if;
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    result:=jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,a.practice,
          l.kind is not null as reviewed,
          case when e.exam_day<today and a.nickname is not null and not a.practice then
            1+(select count(*) from class_archive_internal.exam_attempts b where b.paper_id=e.id
              and b.nickname is not null and not b.practice and b.score>a.score)
          end as my_rank,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        left join class_archive_internal.exam_locks l on l.paper_id=e.id and l.session_id=sid
        where class_archive_internal.exam_active(e.exam_day,e.created_at,today) and l.kind is distinct from 'deleted' and (
          a.paper_id is not null or e.creator=sid or (action='catalog' and e.exam_day<=today)
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids')))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,'reviewed',reviewed,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score,'rank',my_rank,'practice',practice) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
    result:=jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today and class_archive_internal.exam_active(e.exam_day,e.created_at,today)),'[]'));
  end if;
  if result is not null then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
  if action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_active(p.exam_day,p.created_at,today) then
    raise exception 'Retired paper' using errcode='PT410'; end if;
  select kind into disposition from class_archive_internal.exam_locks l
    where l.session_id=sid and l.paper_id=pid;
  if action='forget' then
    -- Legacy clients send {} only for submitted challenges. The session row above
    -- serializes the state check and removal with submissions from other tabs.
    if p.exam_day is not null or payload not in ('{}','{"submitted":true}','{"submitted":false}')
      then raise exception 'Invalid removal' using errcode='22023'; end if;
    if disposition is null then
      select * into attempt from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=sid;
      if found <> coalesce((payload->>'submitted')::boolean,true)
        then raise exception 'Challenge state changed' using errcode='PT409'; end if;
      if attempt.submitted_at is not null then
        delete from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
      end if;
      insert into class_archive_internal.exam_locks(session_id,paper_id,kind,submitted_at)
        values(sid,pid,'deleted',attempt.submitted_at);
    end if;
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return jsonb_build_object('deleted',true);
  end if;
  if disposition='deleted' then raise exception 'Removed' using errcode='PT410'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action='reveal' then
    if p.exam_day is null or not released or payload<>'{}' or attempt.paper_id is not null
      then raise exception 'Review unavailable' using errcode='22023'; end if;
    insert into class_archive_internal.exam_locks(session_id,paper_id,kind) values(sid,pid,'review')
      on conflict do nothing;
    disposition:='review';
  end if;
  if disposition='review' and action in ('submit','practice') then
    raise exception 'Read only' using errcode='PT423';
  end if;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')+
       (select count(*) from class_archive_internal.exam_locks where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      when 5 then grades:=class_archive_internal.exam_marks_v5(p.items,payload->'answers');
      when 4 then grades:=class_archive_internal.exam_marks_v4(p.items,payload->'answers');
      when 3 then grades:=class_archive_internal.exam_marks_v3(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if disposition='review' and p.exam_day<today then
    result:=result||jsonb_build_object('review',(select jsonb_agg(
      jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
      from jsonb_array_elements(p.items) with ordinality x(i,n)));
  elsif attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
  return result;
end $$;

notify pgrst,'reload schema';

-- 20261230172500_exam_sources.sql
-- Main UUIDs retain their historical meaning. Other entities are qualified,
-- so a hidden or removed record cannot be replaced by a different table's row.
create view class_archive_internal.exam_sources with (security_invoker=true) as
  select case chapter when 'continuation' then 'continuation:' else '' end||archive_id::text as source,
    archive_id, 'record'::text as entity, chapter,record_kind,author,record_date as event_date,content
  from public.class_records where archive_id is not null and not hidden and chapter in ('main','continuation')
  union all
  select 'message:'||archive_id::text,archive_id,'message',null,null,author,null,content
  from public.class_page_messages where archive_id is not null and not hidden
  union all
  select 'supplement:'||archive_id::text,archive_id,'supplement',null,null,author,event_date,content
  from public.class_page_supplements where archive_id is not null and not hidden;
revoke all on class_archive_internal.exam_sources from public,anon,authenticated,service_role;

create or replace function class_archive_internal.exam_inputs() returns jsonb
language sql stable set search_path=pg_catalog,pg_temp as $$
  with snapshot as (
    select jsonb_build_object('records',(select jsonb_agg(jsonb_build_object(
        'id',source,'archiveId',archive_id,'recordType',entity,'content',content,'recordKind',record_kind,
        'chapter',chapter,'author',coalesce(author,''),'date',coalesce(event_date,''),'hidden',false)
        order by source) from class_archive_internal.exam_sources),
      'people',(select jsonb_agg(jsonb_build_object('id',id,'archiveId',archive_id,'name',name,
        'alias',alias,'aliases',aliases,'role',coalesce(role,'student')) order by id) from public.class_people)) as data
  )
  select data||jsonb_build_object('revision',encode(sha256(convert_to(data::text,'UTF8')),'hex')) from snapshot
$$;

create or replace function class_archive_internal.exam_visible(items jsonb)
returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
  select not exists (
    select from jsonb_array_elements(items) i, jsonb_array_elements_text(i->'sources') s
    where not exists (select from class_archive_internal.exam_sources r where r.source=s))
$$;

create or replace function class_archive_internal.exam_network_valid(v uuid, bank jsonb)
returns boolean language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  incidence jsonb:=bank->'incidence'; edges jsonb; origin text; distances jsonb;
  diameter int:=0; network jsonb:='{}';
begin
  if jsonb_typeof(incidence) is distinct from 'object' or exists(
    select from jsonb_each(incidence) e(id,ids)
    left join class_archive_internal.exam_sources r on r.source=e.id
    where r.archive_id is null or jsonb_typeof(ids)<>'array'
      or exists(select from jsonb_array_elements_text(ids) m(person)
        where not exists(select from public.class_people p where p.id=m.person
          and (strpos(r.content,'person:'||p.id||'|')>0 or strpos(r.content,'person:'||p.archive_id::text||'|')>0))))
  then return false; end if;
  select jsonb_agg(value) into edges from jsonb_each(incidence) where jsonb_array_length(value)>1;
  for origin in select distinct id from jsonb_array_elements(edges) e,jsonb_array_elements_text(e) t(id) loop
    distances:=class_archive_internal.exam_distances(edges,origin);
    diameter:=greatest(diameter,(select max(value::int) from jsonb_each_text(distances)));
    network:=network||jsonb_build_object(origin,distances);
  end loop;
  return diameter>=2 and to_jsonb(diameter)=bank->'diameter' and not exists(
    select from class_archive_internal.exam_pool pool where version=v and kind='links' and (
      item#>'{question,distinctRecords}' is distinct from 'true'::jsonb
      or item#>'{question,maxSteps}' is distinct from to_jsonb(diameter)
      or item->'distance' is distinct from network->(item#>>'{question,start}')->(item#>>'{question,end}')
      or exists(select from jsonb_array_elements_text(item->'sources') with ordinality s(id,idx)
        where not coalesce(incidence->s.id @> (item->'members'->(idx::int-1)),false)
          or exists(select from jsonb_array_elements_text(incidence->s.id) t(pid)
            where item#>'{question,people}' @> jsonb_build_array(jsonb_build_object('id',pid))
              and not (item->'members'->(idx::int-1) ? pid)))
    ));
end $$;

create or replace function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  revision text; item jsonb; q jsonb; stats jsonb; n int; groups int; item_count int;
  v uuid; part int; checksum text; actual int; previous uuid;
begin
  if bank is null then return class_archive_internal.exam_inputs(); end if;
  v:=(bank->>'version')::uuid;
  revision:=bank->>'revision';
  if v is null or revision is null or bank->>'grader' is distinct from '5' or bank->'certification' is distinct from '1'::jsonb
    or jsonb_typeof(bank->'diameter') is distinct from 'number' or bank->>'seed' is null
    or bank->'rules' is distinct from '[{"type":"choice","count":8,"points":5},{"type":"judge","count":2,"points":5},{"type":"fill","count":2,"points":5},{"type":"links","count":2,"points":10},{"type":"pair","count":2,"points":10}]'::jsonb
    then raise exception 'Invalid exam version' using errcode='22023'; end if;
  if not (bank ? 'batch') then perform pg_advisory_xact_lock(49131,701); end if;
  perform pg_advisory_xact_lock(hashtextextended(v::text,415));
  if bank ? 'items' then
    part:=coalesce((bank->>'batch')::int,0);
    checksum:=encode(sha256(convert_to((bank->'items')::text,'UTF8')),'hex');
    if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part) then
      if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part
        and x.digest=checksum and x.revision=bank->>'revision') then return bank->'version'; end if;
      raise exception 'Chunk mismatch' using errcode='22023';
    end if;
    if part<0 or jsonb_typeof(bank->'items')<>'array' or jsonb_array_length(bank->'items')<1
      or exists(select from class_archive_internal.exam_bank where version=v)
      or exists(select from jsonb_array_elements(bank->'items') i where
        not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
        or i#>>'{question,type}' not in ('choice','fill','judge','links','pair')
        or (i->'question')-array['type','prompt','body','options','people','records','start','end','minSteps','maxSteps','preview','clues','extended','distinctRecords'] <> '{}'
        or (i#>>'{question,type}' in ('choice','fill','judge') and (i->>'group' is distinct from i#>>'{sources,0}'))
        or (i#>>'{question,type}'='fill' and (octet_length(i->>'answer')>32768 or class_archive_internal.exam_normalize(i->>'answer')=''))
        or (i#>>'{question,type}' in ('choice','judge') and (i#>'{question,options}'->((i->>'answer')::int) is null or
          (select count(distinct class_archive_internal.exam_normalize(label)) from jsonb_array_elements_text(i#>'{question,options}') t(label))
          <>case when i#>>'{question,type}'='choice' then 4 else 2 end))
        or (i ? 'variants' and (i#>>'{question,type}'<>'judge' or i->>'answer'<>'1'
          or jsonb_array_length(i->'variants')<1 or position('⟦替换目标⟧' in i#>>'{question,body}')=0)))
      then raise exception 'Invalid exam batch' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(bank->'items') where value#>>'{question,type}'='links' loop
    q:=item->'question';
    n:=jsonb_array_length(q->'records');
    if item->>'group' is distinct from (q->>'start')||'/'||(q->>'end') or (q->>'start') collate "C">=(q->>'end') collate "C" or not (item ?& array['paths','distance','members']) or not (q ?& array['people','records','start','end'])
       or q->'minSteps' is distinct from '2'::jsonb or q->'maxSteps' is distinct from bank->'diameter' or q->'distinctRecords' is distinct from 'true'::jsonb
       or q-array['people','records','start','end','type','minSteps','maxSteps','distinctRecords']<>'{}'
       or q->>'start'=q->>'end'
       or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',q->>'start'),jsonb_build_object('id',q->>'end')))
       or jsonb_typeof(item->'members') is distinct from 'array'
       or exists(select from jsonb_array_elements(item->'members') g where jsonb_typeof(g)<>'array'
         or jsonb_array_length(g)<2 or exists(select from jsonb_array_elements_text(g) m(id)
           where not (q->'people' @> jsonb_build_array(jsonb_build_object('id',m.id)))))
       or n<2
       or jsonb_array_length(q->'people')<>(select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)
       or exists(select from jsonb_array_elements(q->'records') r where r->>'body' is null)
       or (select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)<4
       or exists(select from jsonb_array_elements(q->'people') p where p-array['id','name']<>'{}')
       or exists(select from jsonb_array_elements(q->'records') r where r-array['number','date','body','preview']<>'{}')
       or (select count(distinct (coalesce(r->>'date',''),regexp_replace(r->>'body','\s','','g'))) from jsonb_array_elements(q->'records') r)<>n
       or (select count(distinct s) from jsonb_array_elements_text(item->'sources') s)<>n
       or jsonb_array_length(item->'sources')<>n or jsonb_array_length(item->'members')<>n
       or class_archive_internal.exam_routes_valid(item) is not true
       then raise exception 'Invalid route evidence' using errcode='22023'; end if;
  end loop;

    insert into class_archive_internal.exam_batches(version,batch,revision,digest,sources)
      select v,part,bank->>'revision',checksum,array_agg(distinct split_part(src,':',-1)::uuid)
      from jsonb_array_elements(bank->'items') i, jsonb_array_elements_text(i->'sources') s(src);
    insert into class_archive_internal.exam_pool(version,batch,seq,kind,grp,item)
      select v,part,pos,i#>>'{question,type}',i->>'group',i
      from jsonb_array_elements(bank->'items') with ordinality t(i,pos);
    if bank ? 'batch' then return bank->'version'; end if;
  end if;
  perform pg_advisory_xact_lock(49131,701);
  if revision is distinct from (class_archive_internal.exam_inputs()->>'revision') then
    raise exception 'Exam source changed' using errcode='40001'; end if;
  select version into previous from class_archive_internal.exam_bank;
  if previous=v then return bank->'version'; end if;
  if not (select count(*)=coalesce((bank->>'batches')::int,1) and min(batch)=0 and max(batch)=count(*)-1
      and bool_and(x.revision=bank->>'revision') from class_archive_internal.exam_batches x where version=v)
    or exists(select from (
        select distinct src from class_archive_internal.exam_pool p,
          jsonb_array_elements_text(p.item->'sources') s(src) where p.version=v
      ) refs where not exists(select from class_archive_internal.exam_sources r where r.source=refs.src))
    then raise exception 'Incomplete or stale exam source' using errcode='22023'; end if;
  select count(*) into actual from class_archive_internal.exam_pool where version=v;
  if actual<>coalesce((bank->>'total')::int,jsonb_array_length(bank->'items')) then
    raise exception 'Incomplete exam bank' using errcode='22023'; end if;
  select count(*),count(distinct grp) into item_count,groups from class_archive_internal.exam_pool where version=v and kind='links';
  if class_archive_internal.exam_network_valid(v,bank) is not true then
    raise exception 'Invalid source graph or distances' using errcode='22023'; end if;
  if groups<2 then raise exception 'Insufficient distinct routes'; end if;
  perform class_archive_internal.exam_assignment(v,bank->'rules',v);
  stats:=jsonb_build_object('revision',revision,'generated',clock_timestamp(),'diameter',bank->'diameter',
    'seed',bank->'seed','certified',item_count,'certification',1,'scope',2,'grader',5,'pending',false,'groups',groups,
    'counts',(select jsonb_object_agg(kind,total) from (select kind,count(*) total from class_archive_internal.exam_pool where version=v group by 1) c),
    'distances',(select jsonb_object_agg(d,total) from (select (jsonb_array_length(pool.item->'answer')+1)/2 d,count(*) total
      from class_archive_internal.exam_pool pool where version=v and kind='links' group by 1) c));
  begin
    insert into class_archive_internal.exam_bank(version,rules,items,publication)
    values (v,bank->'rules','[]',stats)
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items,publication=excluded.publication;
    -- Keep the previous bank and recent interrupted uploads. Frozen papers own their items.
    with expired as (delete from class_archive_internal.exam_batches x where x.version<>v and x.version<>previous
      and x.staged_at<clock_timestamp()-interval '1 day' returning x.version,x.batch)
    delete from class_archive_internal.exam_pool p using expired e where p.version=e.version and p.batch=e.batch;
  exception when others then
    raise exception 'Exam installation failed' using errcode='P7112';
  end;
  return bank->'version';
end $$;

notify pgrst,'reload schema';

-- 20261231012500_exam_validation.sql
create or replace function class_archive_internal.exam_network_valid(v uuid, bank jsonb)
returns boolean language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  incidence jsonb:=bank->'incidence'; edges jsonb; origin text; distances jsonb;
  diameter int:=0; network jsonb:='{}';
begin
  if jsonb_typeof(incidence) is distinct from 'object' or exists(
    select from jsonb_each(incidence) e(id,ids)
    left join class_archive_internal.exam_sources r on r.source=e.id
    where r.archive_id is null or jsonb_typeof(ids)<>'array'
      or exists(select from jsonb_array_elements_text(ids) m(person)
        where not exists(select from public.class_people p where p.id=m.person
          and (strpos(r.content,'person:'||p.id||'|')>0 or strpos(r.content,'person:'||p.archive_id::text||'|')>0))))
  then return false; end if;
  select jsonb_agg(value) into edges from jsonb_each(incidence) where jsonb_array_length(value)>1;
  for origin in select distinct id from jsonb_array_elements(edges) e,jsonb_array_elements_text(e) t(id) loop
    distances:=class_archive_internal.exam_distances(edges,origin);
    diameter:=greatest(diameter,(select max(value::int) from jsonb_each_text(distances)));
    network:=network||jsonb_build_object(origin,distances);
  end loop;
  return diameter>=2 and to_jsonb(diameter)=bank->'diameter' and not exists(
    -- Extract each panel's arrays once. Only compare people actually offered
    -- in this panel, including when a source has many other participants.
    with panels as materialized (
      select item->'sources' docs,item->'members' members,
        jsonb_path_query_array(item,'$.question.people[*].id') people,
        item#>'{question,distinctRecords}' distinct_records,item#>'{question,maxSteps}' max_steps,
        item->'distance' distance,item#>>'{question,start}' start_id,item#>>'{question,end}' end_id
      from class_archive_internal.exam_pool where version=v and kind='links'
    )
    select from panels where distinct_records is distinct from 'true'::jsonb
      or max_steps is distinct from to_jsonb(diameter)
      or distance is distinct from network->start_id->end_id
      or exists(select from jsonb_array_elements_text(docs) with ordinality s(id,idx)
        where not coalesce(incidence->s.id @> (members->(idx::int-1)),false)
          or exists(select from jsonb_array_elements_text(incidence->s.id) t(pid)
            where people ? pid and not (members->(idx::int-1) ? pid)))
    );
end $$;

create or replace function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  revision text; item jsonb; q jsonb; stats jsonb; n int; groups int; item_count int;
  v uuid; part int; checksum text; actual int; previous uuid;
begin
  if bank is null then return class_archive_internal.exam_inputs(); end if;
  v:=(bank->>'version')::uuid;
  revision:=bank->>'revision';
  if v is null or revision is null or bank->>'grader' is distinct from '5' or bank->'certification' is distinct from '1'::jsonb
    or jsonb_typeof(bank->'diameter') is distinct from 'number' or bank->>'seed' is null
    or bank->'rules' is distinct from '[{"type":"choice","count":8,"points":5},{"type":"judge","count":2,"points":5},{"type":"fill","count":2,"points":5},{"type":"links","count":2,"points":10},{"type":"pair","count":2,"points":10}]'::jsonb
    then raise exception 'Invalid exam version' using errcode='22023'; end if;
  if not (bank ? 'batch') then perform pg_advisory_xact_lock(49131,701); end if;
  perform pg_advisory_xact_lock(hashtextextended(v::text,415));
  if bank ? 'items' then
    part:=coalesce((bank->>'batch')::int,0);
    checksum:=encode(sha256(convert_to((bank->'items')::text,'UTF8')),'hex');
    if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part) then
      if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part
        and x.digest=checksum and x.revision=bank->>'revision') then return bank->'version'; end if;
      raise exception 'Chunk mismatch' using errcode='22023';
    end if;
    if part<0 or jsonb_typeof(bank->'items')<>'array' or jsonb_array_length(bank->'items')<1
      or exists(select from class_archive_internal.exam_bank where version=v)
      or exists(select from jsonb_array_elements(bank->'items') i where
        not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
        or i#>>'{question,type}' not in ('choice','fill','judge','links','pair')
        or (i->'question')-array['type','prompt','body','options','people','records','start','end','minSteps','maxSteps','preview','clues','extended','distinctRecords'] <> '{}'
        or (i#>>'{question,type}' in ('choice','fill','judge') and (i->>'group' is distinct from i#>>'{sources,0}'))
        or (i#>>'{question,type}'='fill' and (octet_length(i->>'answer')>32768 or class_archive_internal.exam_normalize(i->>'answer')=''))
        or (i#>>'{question,type}' in ('choice','judge') and (i#>'{question,options}'->((i->>'answer')::int) is null or
          (select count(distinct class_archive_internal.exam_normalize(label)) from jsonb_array_elements_text(i#>'{question,options}') t(label))
          <>case when i#>>'{question,type}'='choice' then 4 else 2 end))
        or (i ? 'variants' and (i#>>'{question,type}'<>'judge' or i->>'answer'<>'1'
          or jsonb_array_length(i->'variants')<1 or position('⟦替换目标⟧' in i#>>'{question,body}')=0)))
      then raise exception 'Invalid exam batch' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(bank->'items') where value#>>'{question,type}'='links' loop
    q:=item->'question';
    n:=jsonb_array_length(q->'records');
    if item->>'group' is distinct from (q->>'start')||'/'||(q->>'end') or (q->>'start') collate "C">=(q->>'end') collate "C" or not (item ?& array['paths','distance','members']) or not (q ?& array['people','records','start','end'])
       or q->'minSteps' is distinct from '2'::jsonb or q->'maxSteps' is distinct from bank->'diameter' or q->'distinctRecords' is distinct from 'true'::jsonb
       or q-array['people','records','start','end','type','minSteps','maxSteps','distinctRecords']<>'{}'
       or q->>'start'=q->>'end'
       or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',q->>'start'),jsonb_build_object('id',q->>'end')))
       or jsonb_typeof(item->'members') is distinct from 'array'
       or exists(select from jsonb_array_elements(item->'members') g where jsonb_typeof(g)<>'array'
         or jsonb_array_length(g)<2 or exists(select from jsonb_array_elements_text(g) m(id)
           where not (q->'people' @> jsonb_build_array(jsonb_build_object('id',m.id)))))
       or n<2
       or jsonb_array_length(q->'people')<>(select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)
       or exists(select from jsonb_array_elements(q->'records') r where r->>'body' is null)
       or (select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)<4
       or exists(select from jsonb_array_elements(q->'people') p where p-array['id','name']<>'{}')
       or exists(select from jsonb_array_elements(q->'records') r where r-array['number','date','body','preview']<>'{}')
       or (select count(distinct (coalesce(r->>'date',''),regexp_replace(r->>'body','\s','','g'))) from jsonb_array_elements(q->'records') r)<>n
       or (select count(distinct s) from jsonb_array_elements_text(item->'sources') s)<>n
       or jsonb_array_length(item->'sources')<>n or jsonb_array_length(item->'members')<>n
       or class_archive_internal.exam_routes_valid(item) is not true
       then raise exception 'Invalid route evidence' using errcode='22023'; end if;
  end loop;

    insert into class_archive_internal.exam_batches(version,batch,revision,digest,sources)
      select v,part,bank->>'revision',checksum,array_agg(distinct split_part(src,':',-1)::uuid)
      from jsonb_array_elements(bank->'items') i, jsonb_array_elements_text(i->'sources') s(src);
    insert into class_archive_internal.exam_pool(version,batch,seq,kind,grp,item)
      select v,part,pos,i#>>'{question,type}',i->>'group',i
      from jsonb_array_elements(bank->'items') with ordinality t(i,pos);
    if bank ? 'batch' then return bank->'version'; end if;
  end if;
  perform pg_advisory_xact_lock(49131,701);
  if revision is distinct from (class_archive_internal.exam_inputs()->>'revision') then
    raise exception 'Exam source changed' using errcode='40001'; end if;
  select version into previous from class_archive_internal.exam_bank;
  if previous=v then return bank->'version'; end if;
  if not (select count(*)=coalesce((bank->>'batches')::int,1) and min(batch)=0 and max(batch)=count(*)-1
      and bool_and(x.revision=bank->>'revision') from class_archive_internal.exam_batches x where version=v)
    -- Set difference preserves the typed source key and scans the visibility
    -- projection once, even when many variants share the same evidence.
    or exists(
      select src from class_archive_internal.exam_pool p,
        jsonb_array_elements_text(p.item->'sources') s(src) where p.version=v
      except select source from class_archive_internal.exam_sources)
    then raise exception 'Incomplete or stale exam source' using errcode='22023'; end if;
  select count(*) into actual from class_archive_internal.exam_pool where version=v;
  if actual<>coalesce((bank->>'total')::int,jsonb_array_length(bank->'items')) then
    raise exception 'Incomplete exam bank' using errcode='22023'; end if;
  select count(*),count(distinct grp) into item_count,groups from class_archive_internal.exam_pool where version=v and kind='links';
  if class_archive_internal.exam_network_valid(v,bank) is not true then
    raise exception 'Invalid source graph or distances' using errcode='22023'; end if;
  if groups<2 then raise exception 'Insufficient distinct routes'; end if;
  perform class_archive_internal.exam_assignment(v,bank->'rules',v);
  stats:=jsonb_build_object('revision',revision,'generated',clock_timestamp(),'diameter',bank->'diameter',
    'seed',bank->'seed','certified',item_count,'certification',1,'scope',2,'grader',5,'pending',false,'groups',groups,
    'counts',(select jsonb_object_agg(kind,total) from (select kind,count(*) total from class_archive_internal.exam_pool where version=v group by 1) c),
    'distances',(select jsonb_object_agg(d,total) from (select (jsonb_array_length(pool.item->'answer')+1)/2 d,count(*) total
      from class_archive_internal.exam_pool pool where version=v and kind='links' group by 1) c));
  begin
    insert into class_archive_internal.exam_bank(version,rules,items,publication)
    values (v,bank->'rules','[]',stats)
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items,publication=excluded.publication;
    -- Keep the previous bank and recent interrupted uploads. Frozen papers own their items.
    with expired as (delete from class_archive_internal.exam_batches x where x.version<>v and x.version<>previous
      and x.staged_at<clock_timestamp()-interval '1 day' returning x.version,x.batch)
    delete from class_archive_internal.exam_pool p using expired e where p.version=e.version and p.batch=e.batch;
  exception when others then
    raise exception 'Exam installation failed' using errcode='P7112';
  end;
  return bank->'version';
end $$;

notify pgrst,'reload schema';

-- 20270101010000_exam_route_review.sql
create or replace function class_archive_internal.exam_assignment(v uuid, rules jsonb, salt uuid)
returns text[] language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  routes jsonb; preferred int;
  types text[]; choices jsonb:='{}'; matches text[]; parents int[]; queue int[];
  n int; root int; current_slot int; occupied int; cursor_pos int; k text; g text; tmp text;
begin
  select array_agg(r->>'type' order by pos,t) into types
    from jsonb_array_elements(rules) with ordinality rs(r,pos),generate_series(1,(r->>'count')::int) t;
  n:=cardinality(types);
  matches:=array_fill(null::text,array[n]);
  for k in select distinct unnest(types) loop
    choices:=choices||jsonb_build_object(k,(select jsonb_agg(grp order by rank,grp) from (
      select grp,md5(salt::text||':group:'||k||':'||grp) rank from (
        select distinct grp from class_archive_internal.exam_pool where version=v and kind=k
      ) groups order by rank,grp limit n
    ) ordered));
  end loop;
  -- Preserve the first draw. Only promote a different certified distance
  -- within the first four seeded groups, never delete a matching edge.
  routes:=choices->'links';
  if jsonb_typeof(routes)='array' then
    with shortlist as (
      select pos, (select (p.item->>'distance')::int from class_archive_internal.exam_pool p
        where p.version=v and p.kind='links' and p.grp=c.grp
        order by p.batch,p.seq limit 1) as distance
      from jsonb_array_elements_text(routes) with ordinality c(grp,pos) where pos<=4
    )
    select min(pos)::int-1 into preferred from shortlist
      where distance<>(select distance from shortlist where pos=1);
    if preferred>1 then
      choices:=jsonb_set(choices,'{links}',jsonb_insert(routes-preferred,'{1}',routes->preferred));
    end if;
  end if;
  for root in 1..n loop
    queue:=array[root]; cursor_pos:=1; parents:=array_fill(0,array[n]);
    <<search>>
    while cursor_pos<=cardinality(queue) loop
      current_slot:=queue[cursor_pos]; cursor_pos:=cursor_pos+1;
      if choices->types[current_slot]='null' then exit; end if;
      for g in select value from jsonb_array_elements_text(choices->types[current_slot]) loop
        occupied:=array_position(matches,g);
        if occupied is null then
          while current_slot<>0 loop
            tmp:=matches[current_slot]; matches[current_slot]:=g;
            g:=tmp; current_slot:=parents[current_slot];
          end loop;
          exit search;
        elsif not occupied=any(queue) then
          queue:=array_append(queue,occupied); parents[occupied]:=current_slot;
        end if;
      end loop;
    end loop;
    if matches[root] is null then raise exception 'No complete exam allocation' using errcode='22023'; end if;
  end loop;
  return matches;
end $$;

-- Diagnostic only, never used to score or to construct an open paper.
create function class_archive_internal.exam_invalid_step(item jsonb, a jsonb)
returns int language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  q jsonb:=item->'question'; src text:=q->>'start'; dest text; slot text; k int;
  seen text[]:=array[src]; used text[]:='{}'; doc text; edge jsonb;
begin
  if jsonb_typeof(a) is distinct from 'array' then return null; end if;
  if jsonb_array_length(a)%2=0 then return null; end if;
  k:=(jsonb_array_length(a)+1)/2;
  for i in 0..k-1 loop
    slot:=a->>(2*i);
    dest:=case when i=k-1 then q->>'end' else a->>(2*i+1) end;
    if jsonb_typeof(a->(2*i)) is distinct from 'string' or slot!~'^(0|[1-9][0-9]{0,8})$'
       or (i<k-1 and (jsonb_typeof(a->(2*i+1)) is distinct from 'string' or dest=q->>'end'))
       or dest='' or dest=any(seen) then return i+1; end if;
    doc:=item->'sources'->>(slot::int);
    edge:=item->'members'->(slot::int);
    if doc is null or doc=any(used) or edge is null or not (edge ? src and edge ? dest)
      then return i+1; end if;
    seen:=array_append(seen,dest); used:=array_append(used,doc); src:=dest;
  end loop;
  return null;
end $$;
revoke all on function class_archive_internal.exam_invalid_step(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget','clock')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>(case when action in ('submit','practice') then 131072 else 16384 end)
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock_shared(49131,701);
  today:=class_archive_internal.exam_day(class_archive_internal.exam_now());
  if action='clock' then
    return jsonb_build_object('live',today>=date '2027-01-01','launch',today=date '2026-12-31','midnight',
      ceil(extract(epoch from (((today+1)::timestamp at time zone 'Asia/Shanghai')-class_archive_internal.exam_now()))*1000));
  end if;
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    result:=jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,a.practice,
          l.kind is not null as reviewed,
          case when e.exam_day<today and a.nickname is not null and not a.practice then
            1+(select count(*) from class_archive_internal.exam_attempts b where b.paper_id=e.id
              and b.nickname is not null and not b.practice and b.score>a.score)
          end as my_rank,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        left join class_archive_internal.exam_locks l on l.paper_id=e.id and l.session_id=sid
        where class_archive_internal.exam_active(e.exam_day,e.created_at,today) and l.kind is distinct from 'deleted' and (
          a.paper_id is not null or e.creator=sid or (action='catalog' and e.exam_day<=today)
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids')))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,'reviewed',reviewed,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score,'rank',my_rank,'practice',practice) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
    result:=jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today and class_archive_internal.exam_active(e.exam_day,e.created_at,today)),'[]'));
  end if;
  if result is not null then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
  if action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_active(p.exam_day,p.created_at,today) then
    raise exception 'Retired paper' using errcode='PT410'; end if;
  select kind into disposition from class_archive_internal.exam_locks l
    where l.session_id=sid and l.paper_id=pid;
  if action='forget' then
    -- Legacy clients send {} only for submitted challenges. The session row above
    -- serializes the state check and removal with submissions from other tabs.
    if p.exam_day is not null or payload not in ('{}','{"submitted":true}','{"submitted":false}')
      then raise exception 'Invalid removal' using errcode='22023'; end if;
    if disposition is null then
      select * into attempt from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=sid;
      if found <> coalesce((payload->>'submitted')::boolean,true)
        then raise exception 'Challenge state changed' using errcode='PT409'; end if;
      if attempt.submitted_at is not null then
        delete from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
      end if;
      insert into class_archive_internal.exam_locks(session_id,paper_id,kind,submitted_at)
        values(sid,pid,'deleted',attempt.submitted_at);
    end if;
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return jsonb_build_object('deleted',true);
  end if;
  if disposition='deleted' then raise exception 'Removed' using errcode='PT410'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action='reveal' then
    if p.exam_day is null or not released or payload<>'{}' or attempt.paper_id is not null
      then raise exception 'Review unavailable' using errcode='22023'; end if;
    insert into class_archive_internal.exam_locks(session_id,paper_id,kind) values(sid,pid,'review')
      on conflict do nothing;
    disposition:='review';
  end if;
  if disposition='review' and action in ('submit','practice') then
    raise exception 'Read only' using errcode='PT423';
  end if;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')+
       (select count(*) from class_archive_internal.exam_locks where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      when 5 then grades:=class_archive_internal.exam_marks_v5(p.items,payload->'answers');
      when 4 then grades:=class_archive_internal.exam_marks_v4(p.items,payload->'answers');
      when 3 then grades:=class_archive_internal.exam_marks_v3(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if disposition='review' and p.exam_day<today then
    result:=result||jsonb_build_object('review',(select jsonb_agg(
      jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
      from jsonb_array_elements(p.items) with ordinality x(i,n)));
  elsif attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'invalidSteps',(select jsonb_object_agg(n::text,
        class_archive_internal.exam_invalid_step(i,attempt.answers->(n::int-1)))
        from jsonb_array_elements(p.items) with ordinality x(i,n)
        where p.grader=5 and i#>>'{question,type}'='links' and attempt.marks->>(n::int-1)='0'),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
  return result;
end $$;
