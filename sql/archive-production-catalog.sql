-- Supabase SQL Editor (maintainer). Read-only metadata, without source rows, secrets or session headers.
begin transaction read only;
select n.nspname,c.relname,c.relkind,c.relrowsecurity,c.relforcerowsecurity,c.reloptions
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','storage') and c.relkind in ('r','v','m','p') order by 1,2;
select table_schema,table_name,column_name,data_type,is_nullable,is_identity
from information_schema.columns where table_schema in ('public','storage') order by 1,2,ordinal_position;
select conrelid::regclass,conname,contype,pg_get_constraintdef(oid)
from pg_constraint where connamespace='public'::regnamespace order by 1,2;
select schemaname,tablename,indexname,indexdef from pg_indexes where schemaname in ('public','storage');
select n.nspname,c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid)
from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
where not t.tgisinternal and n.nspname in ('public','storage');
select schemaname,tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname in ('public','storage');
select table_schema,table_name,grantee,privilege_type from information_schema.table_privileges
where table_schema in ('public','storage') and grantee in ('anon','authenticated','PUBLIC','service_role');
select column_name,table_name,grantee,privilege_type from information_schema.column_privileges
where table_schema='public' and grantee in ('anon','authenticated','PUBLIC');
select p.oid::regprocedure,pg_get_userbyid(p.proowner) owner,p.prosecdef,p.proconfig,p.proacl
from pg_proc p where p.pronamespace='public'::regnamespace order by 1;
select member.rolname member, parent.rolname inherited_role, member.rolinherit, member.rolbypassrls
from pg_auth_members m join pg_roles member on member.oid=m.member join pg_roles parent on parent.oid=m.roleid
where member.rolname in ('anon','authenticated','service_role');
select pg_describe_object(classid,objid,objsubid) dependent,deptype
from pg_depend where refobjid=to_regclass('public.class_quotes');
select 'view' kind,schemaname || '.' || viewname name from pg_views
where schemaname='public' and definition ~* 'class_quotes|merge_qb|game_'
union all
select 'routine',p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.prosrc ~* 'class_quotes|merge_qb|game_';
select id,public,file_size_limit,allowed_mime_types from storage.buckets where id='classrecord-private';
select split_part(name,'/',1) type,split_part(name,'/',2) category,count(*)
from storage.objects where bucket_id='classrecord-private' group by 1,2 order by 1,2;
rollback;
