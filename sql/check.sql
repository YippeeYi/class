-- Class archive Supabase final environment check (read-only).
-- Run after sql/setup.sql or against an existing production project. Results
-- identify missing/drifted tables, fields, indexes, functions, RLS, bucket and
-- policy configuration. This file deliberately makes no destructive changes.

with
content_tables(table_schema, table_name, has_hidden_column, admin_only) as (
    values
        ('public', 'class_records', true, false),
        ('public', 'class_people', false, false),
        ('public', 'class_record_pages', true, true),
        ('public', 'class_page_messages', true, false),
        ('public', 'class_page_supplements', true, false),
        ('public', 'class_materials', false, false),
        ('public', 'class_quiz_questions', false, true),
        ('public', 'class_credits_page', false, false),
        ('public', 'class_private_assets', false, false)
),
private_tables(table_schema, table_name) as (
    values
        ('public', 'invite_codes'),
        ('public', 'invite_access_sessions'),
        ('public', 'invite_code_settings'),
        ('public', 'invite_code_attempts')
),
required_functions(function_name, arg_types, should_be_public_executable) as (
    values
        ('hash_invite_secret', 'text', false),
        ('invite_request_fingerprint', '', false),
        ('verify_invite_code', 'text', true),
        ('refresh_invite_access', 'text', true),
        ('has_class_record_access', '', true),
        ('has_class_record_admin_access', '', true),
        ('get_class_record_order', 'boolean', false),
        ('resolve_class_archive_file', 'text, boolean', true),
        ('get_class_archive_complete_order', '', true),
        ('get_class_archive_write_contract', '', false),
        ('apply_class_archive_patch_v2', 'uuid, jsonb', false),
        ('get_class_data_version', '', true),
        ('revoke_invite_access_session', 'uuid', false),
        ('revoke_all_invite_access_sessions', '', false),
        ('get_invite_access_session_overview', '', false),
        ('list_invite_access_sessions', '', false),
        ('cleanup_invite_code_attempts', '', false)
),
table_state as (
    select
        ct.table_schema,
        ct.table_name,
        ct.has_hidden_column,
        ct.admin_only,
        c.oid as table_oid,
        coalesce(c.relrowsecurity, false) as rls_enabled
    from content_tables ct
    left join pg_namespace n on n.nspname = ct.table_schema
    left join pg_class c on c.relnamespace = n.oid and c.relname = ct.table_name
),
policy_state as (
    select
        ts.table_schema,
        ts.table_name,
        ts.has_hidden_column,
        ts.admin_only,
        ts.rls_enabled,
        exists (
            select 1
            from pg_policy p
            where p.polrelid = ts.table_oid
              and p.polcmd = 'r'
              and pg_get_expr(p.polqual, p.polrelid) ilike '%has_class_record_access%'
        ) as has_access_policy,
        exists (
            select 1
            from pg_policy p
            where p.polrelid = ts.table_oid
              and p.polcmd = 'r'
              and pg_get_expr(p.polqual, p.polrelid) ilike '%hidden%'
              and pg_get_expr(p.polqual, p.polrelid) ilike '%has_class_record_admin_access%'
        ) as hidden_admin_policy,
        exists (
            select 1
            from pg_policy p
            where p.polrelid = ts.table_oid
              and p.polcmd = 'r'
              and pg_get_expr(p.polqual, p.polrelid) ilike '%has_class_record_admin_access%'
        ) as has_admin_policy,
        exists (
            select 1
            from pg_policy p
            where p.polrelid = ts.table_oid
              and p.polcmd = 'r'
              and regexp_replace(pg_get_expr(p.polqual, p.polrelid), '\s+', '', 'g') in ('true', '(true)')
        ) as has_using_true_policy
        ,(
            select count(*)
            from pg_policy p
            where p.polrelid = ts.table_oid
              and p.polcmd = 'r'
        ) as select_policy_count
        ,(
            select count(*)
            from pg_policy p
            where p.polrelid = ts.table_oid
              and p.polcmd in ('a', 'w', 'd', '*')
        ) as write_policy_count
        ,has_table_privilege('anon', format('%I.%I', ts.table_schema, ts.table_name), 'insert,update,delete,truncate,references,trigger') as anon_can_write
        ,has_table_privilege('authenticated', format('%I.%I', ts.table_schema, ts.table_name), 'insert,update,delete,truncate,references,trigger') as authenticated_can_write
    from table_state ts
),
private_grants as (
    select
        pt.table_schema,
        pt.table_name,
        has_table_privilege('anon', format('%I.%I', pt.table_schema, pt.table_name), 'select') as anon_can_select,
        has_table_privilege('authenticated', format('%I.%I', pt.table_schema, pt.table_name), 'select') as authenticated_can_select,
        has_table_privilege('anon', format('%I.%I', pt.table_schema, pt.table_name), 'insert,update,delete,truncate,references,trigger') as anon_can_write,
        has_table_privilege('authenticated', format('%I.%I', pt.table_schema, pt.table_name), 'insert,update,delete,truncate,references,trigger') as authenticated_can_write,
        (
            select count(*)
            from pg_policy p
            where p.polrelid = to_regclass(format('%I.%I', pt.table_schema, pt.table_name))
        ) as policy_count
    from private_tables pt
),
function_state as (
    select
        rf.function_name,
        rf.arg_types,
        rf.should_be_public_executable,
        p.oid as function_oid,
        coalesce(p.prosecdef, false) as security_definer,
        coalesce(array_to_string(p.proconfig, ','), '') as proconfig,
        coalesce(has_function_privilege('anon', p.oid, 'execute'), false) as anon_can_execute,
        coalesce(has_function_privilege('authenticated', p.oid, 'execute'), false) as authenticated_can_execute,
        coalesce(has_function_privilege('public', p.oid, 'execute'), false) as public_can_execute
    from required_functions rf
    left join pg_proc p on p.oid = to_regprocedure(format('public.%I(%s)', rf.function_name, rf.arg_types))
),
-- Fresh installations have only the Edge fence. Production can also retain
-- these two narrower, restrictive emergency denials from the archive cutover.
storage_reads as (
    select p.polname, pg_get_expr(p.polqual, p.polrelid) as predicate,
           p.polcmd = 'r' and not p.polpermissive
           and cardinality(p.polroles) = 2
           and p.polroles @> array['anon'::regrole::oid, 'authenticated'::regrole::oid] as restrictive_for_readers
    from pg_policy p
    where p.polrelid = 'storage.objects'::regclass and p.polcmd in ('r', '*')
),
storage_policy as (
    select
        exists (
            select 1 from storage.buckets
            where id = 'classrecord-private' and public = false
        ) as private_bucket_ok,
        (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass)
        and exists (
            select 1 from storage_reads
            where polname = 'classrecord_private_edge_only' and restrictive_for_readers
              and predicate = $$(bucket_id IS DISTINCT FROM 'classrecord-private'::text)$$
        ) as storage_edge_only_ok,
        exists (
            select 1 from storage_reads
            where polname <> 'classrecord_private_edge_only'
              and (restrictive_for_readers and predicate = case polname
                  when 'classrecord_emergency_map_deny' then
                      $$((bucket_id IS DISTINCT FROM 'classrecord-private'::text) OR (name IS DISTINCT FROM 'images/private/meal-map.png'::text))$$
                  when 'classrecord_emergency_scan_83_deny' then
                      $$((bucket_id IS DISTINCT FROM 'classrecord-private'::text) OR (name IS DISTINCT FROM 'images/record-pages/83.jpeg'::text))$$
              end) is not true
        ) as storage_has_unexpected_read,
        exists (
            select 1 from storage_reads where predicate in ('true', '(true)')
        ) as storage_has_using_true,
        exists (
            select 1 from pg_policy
            where polrelid = 'storage.objects'::regclass and polcmd in ('a', 'w', 'd', '*')
        ) as storage_has_write_policy
),
invite_schema as (
    select
        exists (
            select 1 from information_schema.columns
            where table_schema = 'public'
              and table_name = 'invite_codes'
              and column_name = 'access_level'
        ) as invite_codes_has_access_level,
        exists (
            select 1 from information_schema.columns
            where table_schema = 'public'
              and table_name = 'invite_access_sessions'
              and column_name = 'access_level'
        ) as sessions_has_access_level,
        not exists (
            select required.column_name
            from (values
                ('created_at'), ('last_seen_at'), ('expires_at'), ('revoked_at'),
                ('last_origin_hash'), ('refresh_window_started_at'), ('refresh_count'),
                ('risk_flags'), ('risk_flagged_at')
            ) as required(column_name)
            where not exists (
                select 1 from information_schema.columns c
                where c.table_schema = 'public'
                  and c.table_name = 'invite_access_sessions'
                  and c.column_name = required.column_name
            )
        ) as sessions_has_lifecycle_metadata,
        exists (
            select 1
            from pg_constraint
            where conrelid = to_regclass('public.invite_codes')
              and conname = 'invite_codes_access_level_check'
              and pg_get_constraintdef(oid) ilike '%normal%'
              and pg_get_constraintdef(oid) ilike '%admin%'
        ) as invite_codes_has_access_level_check,
        exists (
            select 1
            from pg_constraint
            where conrelid = to_regclass('public.invite_access_sessions')
              and conname = 'invite_access_sessions_access_level_check'
              and pg_get_constraintdef(oid) ilike '%normal%'
              and pg_get_constraintdef(oid) ilike '%admin%'
        ) as sessions_has_access_level_check,
        exists (
            select 1
            from pg_constraint
            where conrelid = to_regclass('public.invite_access_sessions')
              and conname = 'invite_access_sessions_token_hash_format_check'
              and pg_get_constraintdef(oid) ilike '%64%'
        ) as sessions_has_token_hash_check,
        not exists (
            select 1 from public.invite_codes
            where access_level is null
               or access_level not in ('normal', 'admin')
        ) as invite_codes_access_levels_valid,
        not exists (
            select 1 from public.invite_access_sessions
            where access_level is null
               or access_level not in ('normal', 'admin')
        ) as sessions_access_levels_valid,
        exists (
            select 1 from information_schema.tables
            where table_schema = 'public'
              and table_name = 'invite_code_attempts'
        ) as attempts_table_exists,
        exists (
            select 1
            from pg_indexes
            where schemaname = 'public'
              and tablename = 'invite_code_attempts'
              and indexname = 'invite_code_attempts_recent_idx'
        ) as attempts_recent_index_exists,
        exists (
            select 1
            from pg_indexes
            where schemaname = 'public'
              and tablename = 'invite_code_attempts'
              and indexname = 'invite_code_attempts_cleanup_idx'
        ) as attempts_cleanup_index_exists
),
invite_hardening as (
    select
        pg_get_functiondef(to_regprocedure('public.invite_request_fingerprint()')) as fingerprint_definition,
        pg_get_functiondef(to_regprocedure('public.verify_invite_code(text)')) as verify_definition,
        pg_get_functiondef(to_regprocedure('public.refresh_invite_access(text)')) as refresh_definition,
        pg_get_functiondef(to_regprocedure('public.has_class_record_access()')) as access_definition,
        pg_get_functiondef(to_regprocedure('public.has_class_record_admin_access()')) as admin_definition,
        coalesce(has_function_privilege('service_role', to_regprocedure('public.revoke_invite_access_session(uuid)'), 'execute'), false) as service_can_revoke_one,
        coalesce(has_function_privilege('service_role', to_regprocedure('public.revoke_all_invite_access_sessions()'), 'execute'), false) as service_can_revoke_all,
        coalesce(has_function_privilege('service_role', to_regprocedure('public.get_invite_access_session_overview()'), 'execute'), false) as service_can_view_overview,
        coalesce(has_function_privilege('service_role', to_regprocedure('public.list_invite_access_sessions()'), 'execute'), false) as service_can_list_sessions,
        coalesce(has_function_privilege('anon', to_regprocedure('public.get_invite_access_session_overview()'), 'execute'), true) as anon_can_view_overview,
        coalesce(has_function_privilege('anon', to_regprocedure('public.list_invite_access_sessions()'), 'execute'), true) as anon_can_list_sessions,
        coalesce(has_function_privilege('service_role', to_regprocedure('public.cleanup_invite_code_attempts()'), 'execute'), false) as service_can_cleanup
)

select
    'storage.bucket_private' as check_item,
    case when private_bucket_ok then 'PASS' else 'FAIL' end as result,
    'classrecord-private bucket must be public=false' as detail
from storage_policy

union all
select
    'storage.select_policy_access_check',
    case when storage_edge_only_ok then 'PASS' else 'FAIL' end,
    'storage.objects must enforce RLS and the restrictive Edge-only private bucket policy for both readers'
from storage_policy

union all
select
    'storage.no_extra_select_policy',
    case when not storage_has_unexpected_read then 'PASS' else 'FAIL' end,
    'only the two exact restrictive emergency denials may accompany the Edge-only policy'
from storage_policy

union all
select
    'storage.no_using_true_policy',
    case when not storage_has_using_true then 'PASS' else 'FAIL' end,
    'storage.objects must not have USING (true) select policy'
from storage_policy

union all
select
    'storage.no_write_policy',
    case when not storage_has_write_policy then 'PASS' else 'FAIL' end,
    'frontend roles must not receive Storage INSERT/UPDATE/DELETE policies'
from storage_policy

union all
select
    'schema.quiz_required_columns',
    case when not exists (
        select required.column_name
        from (values
            ('id'), ('content_key'), ('question_group'), ('question_type'),
            ('prompt'), ('choices'), ('answer'), ('explanation'),
            ('image_path'), ('sort_order'), ('raw')
        ) as required(column_name)
        except
        select columns.column_name
        from information_schema.columns
        where columns.table_schema = 'public'
          and columns.table_name = 'class_quiz_questions'
    ) then 'PASS' else 'FAIL' end,
    'public.class_quiz_questions must contain every column used by the migration script'

union all
select
    'content.rls_enabled.' || table_name,
    case when rls_enabled then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' must enable RLS'
from policy_state

union all
select
    'content.single_select_policy.' || table_name,
    case when select_policy_count = 1 then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' must have exactly one SELECT policy'
from policy_state

union all
select
    'content.no_write_policy.' || table_name,
    case when write_policy_count = 0 then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' must not have INSERT/UPDATE/DELETE policies'
from policy_state

union all
select
    'content.no_anon_write_grant.' || table_name,
    case when not anon_can_write then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' anon must not have write grants'
from policy_state

union all
select
    'content.no_authenticated_write_grant.' || table_name,
    case when not authenticated_can_write then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' authenticated must not have write grants'
from policy_state

union all
select
    'content.select_policy_access_check.' || table_name,
    case when has_access_policy then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' select policy must use has_class_record_access()'
from policy_state

union all
select
    'content.hidden_admin_policy.' || table_name,
    case
        when admin_only and has_admin_policy then 'PASS'
        when not has_hidden_column then 'PASS'
        when hidden_admin_policy then 'PASS'
        else 'FAIL'
    end,
    table_schema || '.' || table_name || ' hidden rows must require has_class_record_admin_access() when hidden column exists'
from policy_state

union all
select
    'content.admin_only_policy.' || table_name,
    case
        when not admin_only then 'PASS'
        when has_admin_policy then 'PASS'
        else 'FAIL'
    end,
    table_schema || '.' || table_name || ' admin-only content must require has_class_record_admin_access()'
from policy_state

union all
select
    'content.no_using_true_policy.' || table_name,
    case when not has_using_true_policy then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' must not have USING (true) select policy'
from policy_state

union all
select
    'private.no_anon_select.' || table_name,
    case when not anon_can_select then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' anon must not directly select'
from private_grants

union all
select
    'private.no_policy.' || table_name,
    case when policy_count = 0 then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' must have no direct-access RLS policies'
from private_grants

union all
select
    'private.no_anon_write.' || table_name,
    case when not anon_can_write then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' anon must not write'
from private_grants

union all
select
    'private.no_authenticated_write.' || table_name,
    case when not authenticated_can_write then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' authenticated must not write'
from private_grants

union all
select
    'private.no_authenticated_select.' || table_name,
    case when not authenticated_can_select then 'PASS' else 'FAIL' end,
    table_schema || '.' || table_name || ' authenticated must not directly select'
from private_grants

union all
select
    'function.exists.' || function_name,
    case when function_oid is not null then 'PASS' else 'FAIL' end,
    'required function public.' || function_name || '(' || arg_types || ') must exist'
from function_state

union all
select
    'function.security_definer.' || function_name,
    case when security_definer then 'PASS' else 'FAIL' end,
    'public.' || function_name || ' must be SECURITY DEFINER'
from function_state

union all
select
    'function.search_path.' || function_name,
    case
        when function_name in ('get_class_record_order', 'get_class_data_version','resolve_class_archive_file','get_class_archive_complete_order')
            and proconfig ilike '%search_path=public, pg_temp%' then 'PASS'
        when function_name in ('get_class_archive_write_contract','apply_class_archive_patch_v2')
            and proconfig ilike '%search_path=pg_catalog, pg_temp%' then 'PASS'
        when function_name not in ('get_class_record_order','get_class_data_version','resolve_class_archive_file',
            'get_class_archive_complete_order','get_class_archive_write_contract','apply_class_archive_patch_v2')
            and proconfig ilike '%search_path=public, extensions%' then 'PASS'
        else 'FAIL'
    end,
    'public.' || function_name || ' must use its declared restricted search_path'
from function_state

union all
select
    'function.execute_grant.' || function_name,
    case
        when should_be_public_executable and anon_can_execute and authenticated_can_execute then 'PASS'
        when not should_be_public_executable and not anon_can_execute and not authenticated_can_execute and not public_can_execute then 'PASS'
        else 'FAIL'
    end,
    case
        when should_be_public_executable then 'anon/authenticated should execute only this public RPC/helper'
        else 'anon/authenticated/public should not execute this internal helper directly'
    end
from function_state

union all
select
    'invite_schema.invite_codes_access_level',
    case when invite_codes_has_access_level then 'PASS' else 'FAIL' end,
    'invite_codes must include access_level'
from invite_schema

union all
select
    'invite_schema.sessions_access_level',
    case when sessions_has_access_level then 'PASS' else 'FAIL' end,
    'invite_access_sessions must include access_level'
from invite_schema

union all
select
    'invite_schema.session_lifecycle_metadata',
    case when sessions_has_lifecycle_metadata then 'PASS' else 'FAIL' end,
    'sessions must record created/last-used/absolute-expiry/revocation and non-blocking anomaly metadata'
from invite_schema

union all
select
    'invite_schema.invite_codes_access_level_check',
    case when invite_codes_has_access_level_check then 'PASS' else 'FAIL' end,
    'invite_codes access_level must be constrained to normal/admin'
from invite_schema

union all
select
    'invite_schema.sessions_access_level_check',
    case when sessions_has_access_level_check then 'PASS' else 'FAIL' end,
    'invite_access_sessions access_level must be constrained to normal/admin'
from invite_schema

union all
select
    'invite_schema.session_token_hash_format',
    case when sessions_has_token_hash_check then 'PASS' else 'FAIL' end,
    'session table must store a 64-character SHA-256 hex hash, never the bearer token'
from invite_schema

union all
select
    'invite_schema.invite_codes_access_levels_valid',
    case when invite_codes_access_levels_valid then 'PASS' else 'FAIL' end,
    'invite_codes must contain only normal/admin access_level values'
from invite_schema

union all
select
    'invite_schema.sessions_access_levels_valid',
    case when sessions_access_levels_valid then 'PASS' else 'FAIL' end,
    'invite_access_sessions must contain only normal/admin access_level values'
from invite_schema

union all
select
    'invite_schema.attempts_table',
    case when attempts_table_exists then 'PASS' else 'FAIL' end,
    'invite_code_attempts must exist for rate limiting'
from invite_schema

union all
select
    'invite_schema.attempts_recent_index',
    case when attempts_recent_index_exists then 'PASS' else 'FAIL' end,
    'invite_code_attempts_recent_idx must exist'
from invite_schema

union all
select
    'invite_schema.attempts_cleanup_index',
    case when attempts_cleanup_index_exists then 'PASS' else 'FAIL' end,
    'invite_code_attempts_cleanup_idx must support operational cleanup'
from invite_schema

union all
select
    'invite.absolute_session_lifetime',
    case when refresh_definition ilike '%expires_at > now()%'
           and refresh_definition ilike '%created_at%365 days%'
           and access_definition ilike '%expires_at > now()%'
           and admin_definition ilike '%expires_at > now()%'
         then 'PASS' else 'FAIL' end,
    'refresh and access helpers must enforce explicit expiry plus the 365-day defensive bound'
from invite_hardening

union all
select
    'invite.token_generation_and_hashing',
    case when verify_definition ilike '%gen_random_bytes(32)%'
           and verify_definition ilike '%hash_invite_secret(access_token)%'
           and verify_definition ilike '%accessToken%access_token%'
         then 'PASS' else 'FAIL' end,
    'invite exchange must return a 256-bit random token while persisting only its peppered hash'
from invite_hardening

union all
select
    'invite.non_blocking_anomaly_detection',
    case when refresh_definition ilike '%high_refresh_rate%'
           and refresh_definition ilike '%rapid_origin_change%'
           and refresh_definition ilike '%last_origin_hash%'
         then 'PASS' else 'FAIL' end,
    'refresh must record pseudonymous anomaly flags without IP/device binding'
from invite_hardening

union all
select
    'invite.admin_session_visibility',
    case when service_can_view_overview and service_can_list_sessions
           and not anon_can_view_overview and not anon_can_list_sessions
         then 'PASS' else 'FAIL' end,
    'service_role may inspect session metadata, while anon cannot access it'
from invite_hardening

union all
select
    'invite.multi_axis_rate_limit',
    case when fingerprint_definition ilike '%rate:ip:%'
           and fingerprint_definition not ilike '%user-agent%'
           and verify_definition ilike '%rate:code:%'
           and verify_definition ilike '%rate:global%'
         then 'PASS' else 'FAIL' end,
    'verification must rate-limit by trusted proxy IP, attempted code, and global volume without User-Agent dependence'
from invite_hardening

union all
select
    'invite.rate_limit_no_write_amplification',
    case when split_part(
                   split_part(verify_definition, 'if recent_failures', 2),
                   'end if;',
                   1
               ) not ilike '%insert into public.invite_code_attempts%'
         then 'PASS' else 'FAIL' end,
    'an already-open invite limiter must reject without appending more attempt rows'
from invite_hardening

union all
select
    'invite.no_inline_history_cleanup',
    case when verify_definition not ilike '%delete from public.invite_code_attempts%' then 'PASS' else 'FAIL' end,
    'verify_invite_code must not delete historical attempts on every request'
from invite_hardening

union all
select
    'invite.service_revocation_and_cleanup',
    case when service_can_revoke_one and service_can_revoke_all and service_can_cleanup then 'PASS' else 'FAIL' end,
    'service_role must be able to revoke one/all sessions and run explicit attempt cleanup'
from invite_hardening

order by check_item;

-- The business revision table has no anonymous/direct read or write grants.
select 'business_version.private_table' as check_name,
    case when not has_table_privilege('anon', 'public.class_data_version', 'select')
          and not has_table_privilege('authenticated', 'public.class_data_version', 'select')
          and not has_table_privilege('anon', 'public.class_data_version', 'update')
         then 'PASS' else 'FAIL' end as status;
select 'business_version.triggers' as check_name,
    case when count(*) = 10 then 'PASS' else 'FAIL' end as status
from pg_trigger
where tgname = 'business_data_changed' and not tgisinternal and tgenabled = 'O'
  and tgrelid in (
    'public.class_records'::regclass, 'public.class_people'::regclass,
    'public.class_record_pages'::regclass, 'public.class_page_messages'::regclass,
    'public.class_page_supplements'::regclass, 'public.class_materials'::regclass,
    'public.class_quiz_questions'::regclass, 'public.class_credits_page'::regclass,
    'public.class_private_assets'::regclass,'public.class_archive_media'::regclass
  );

-- Inspect the new archive surfaces alongside the historical access checks.
select
    'archive.private_catalog_and_journal' as check_item,
    case when to_regclass('public.class_archive_media') is not null
          and to_regclass('class_archive_internal.patch_receipts') is not null
          and not has_table_privilege('anon','public.class_archive_media','select')
          and not has_table_privilege('authenticated','public.class_archive_media','select')
          and not has_schema_privilege('anon','class_archive_internal','usage')
          and not has_schema_privilege('authenticated','class_archive_internal','usage')
         then 'PASS' else 'FAIL' end as result
union all
select 'archive.service_only_patch',
    case when has_function_privilege('service_role',to_regprocedure('public.apply_class_archive_patch_v2(uuid,jsonb)'),'execute')
          and not has_function_privilege('anon',to_regprocedure('public.apply_class_archive_patch_v2(uuid,jsonb)'),'execute')
          and not has_function_privilege('authenticated',to_regprocedure('public.apply_class_archive_patch_v2(uuid,jsonb)'),'execute')
         then 'PASS' else 'FAIL' end
union all
select 'archive.reader_cannot_query_raw',
    case when not exists (
        select 1 from unnest(array['class_records','class_page_messages','class_page_supplements','class_people','class_materials','class_credits_page']) as t(name)
        where has_column_privilege('anon','public.' || t.name,'raw','select')
           or has_column_privilege('authenticated','public.' || t.name,'raw','select')
    ) then 'PASS' else 'FAIL' end;

select 'archive.physical_record_boundary' as check_item,
    case when not has_any_column_privilege('anon','public.class_records','select')
          and not has_any_column_privilege('authenticated','public.class_records','select')
          and has_table_privilege('anon','public.class_archive_records','select')
          and not has_any_column_privilege('anon','public.class_page_supplements','select')
          and not has_any_column_privilege('authenticated','public.class_page_supplements','select')
          and has_table_privilege('anon','public.class_archive_supplements','select')
          and (public.get_class_archive_write_contract()->>'legacy_writes_blocked')::boolean
         then 'PASS' else 'FAIL' end as result
union all
select 'archive.former_quotes_boundary',
    case when to_regclass('public.class_quotes') is null or (
          not has_any_column_privilege('anon',to_regclass('public.class_quotes'),'select')
          and not has_any_column_privilege('authenticated',to_regclass('public.class_quotes'),'select'))
         then 'PASS' else 'FAIL' end;

select 'annotations.private_and_moderated' as check_item,
  case when (select relrowsecurity from pg_class where oid='class_archive_internal.annotations'::regclass)
    and has_function_privilege('service_role','public.manage_class_annotations(text,jsonb)','execute')
    and not exists (select from unnest(array['anon','authenticated']) reader
      where has_function_privilege(reader,'public.manage_class_annotations(text,jsonb)','execute')
        or has_table_privilege(reader,'class_archive_internal.annotations','select,insert,update,delete')
        or has_schema_privilege(reader,'class_archive_internal','usage')
        or not has_function_privilege(reader,'public.get_class_annotations(uuid,boolean)','execute')
        or not has_function_privilege(reader,'public.submit_class_annotation(uuid,boolean,uuid,text,text,uuid,text)','execute'))
    and not exists (select from class_archive_internal.annotation_targets where matches<>1)
  then 'PASS' else 'FAIL' end as result;

select 'exams.private_and_server_graded' as check_item,
  case when (select count(*)=6 and bool_and(relrowsecurity) from pg_class
     where relnamespace='class_archive_internal'::regnamespace and relname in ('exam_bank','exam_papers','exam_attempts','exam_locks','exam_pool','exam_batches'))
    and position('action=''library''' in pg_get_functiondef('public.class_exam(text,uuid,jsonb)'::regprocedure))>0
    and position('exam_marks_v5' in pg_get_functiondef('public.class_exam'::regproc))>0
    and position('exam_marks_v3' in pg_get_functiondef('public.class_exam'::regproc))>0
    and position('exam_active' in pg_get_functiondef('public.class_exam'::regproc))>0
    and has_function_privilege('service_role','public.publish_exam_archive(text,uuid,jsonb,text,jsonb)','execute')
    and position('Challenge state changed' in pg_get_functiondef('public.class_exam'::regproc))>0
    and position('action=''reveal''' in pg_get_functiondef('public.class_exam'::regproc))>0
    and has_function_privilege('service_role','public.manage_exam_bank(jsonb)','execute')
    and not exists (select from unnest(array['anon','authenticated']) reader
      where has_schema_privilege(reader,'class_archive_internal','usage')
        or has_function_privilege(reader,'public.publish_exam_archive(text,uuid,jsonb,text,jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_inputs()','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_active(date,timestamptz,date)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_now()','execute')
        or has_function_privilege(reader,'public.manage_exam_bank(jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_marks_v1(jsonb,jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_marks_v2(jsonb,jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_draw(uuid,jsonb,uuid)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_assignment(uuid,jsonb,uuid)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_marks_v5(jsonb,jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_hops(jsonb,jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_network_valid(uuid,jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_distances(jsonb,text)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_routes_valid(jsonb)','execute')
        or has_function_privilege(reader,'class_archive_internal.exam_marks_v4(jsonb,jsonb)','execute')
        or has_table_privilege(reader,'class_archive_internal.exam_sources','select')
        or has_table_privilege(reader,'class_archive_internal.exam_pool','select,insert,update,delete')
        or has_table_privilege(reader,'class_archive_internal.exam_batches','select,insert,update,delete')
        or has_function_privilege(reader,'class_archive_internal.exam_marks_v3(jsonb,jsonb)','execute')
        or not has_function_privilege(reader,'public.class_exam(text,uuid,jsonb)','execute')
        or has_table_privilege(reader,'class_archive_internal.exam_locks','select,insert,update,delete')
        or has_table_privilege(reader,'class_archive_internal.exam_papers','select,insert,update,delete')
        or has_table_privilege(reader,'class_archive_internal.exam_attempts','select,insert,update,delete')
        or has_table_privilege(reader,'class_archive_internal.exam_bank','select,insert,update,delete'))
  then 'PASS' else 'FAIL' end as result;
