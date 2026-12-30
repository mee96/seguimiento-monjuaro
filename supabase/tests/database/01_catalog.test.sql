-- Check 4 (RLS, FORCE RLS and grants) and the SQL side of check 6 (anonymous access).
-- Evidence for decision P1. Privileges are checked as EFFECTIVE privileges
-- (has_*_privilege, which includes grants through PUBLIC and inherited roles)
-- against an explicit allow-list, and default privileges are checked by creating
-- new objects inside this transaction. Synthetic data only.
begin;
\ir setup.inc

select plan(26);

-- Relations of every kind in the schemas we own (tables, partitioned tables, views,
-- materialized views, foreign tables), and the privileges a role can hold on them.
create temp view rel as
  select c.oid, n.nspname || '.' || c.relname as name, c.relkind
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'v', 'm', 'f');
create temp view priv(p) as
  values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN');

-- Audit B-02: the list must hold every privilege this server knows on a table (PostgreSQL 17
-- added MAINTAIN), so a privilege added by a future version makes this test fail.
select set_eq(
  $$ select p from priv $$,
  $$ select distinct privilege_type from aclexplode(acldefault('r', 'postgres'::regrole)) $$,
  'the privilege list covers every table privilege of this server, MAINTAIN included');

-- RLS ---------------------------------------------------------------------------
select is_empty(
  $$ select name from rel where relkind in ('r', 'p')
     and not exists (select 1 from pg_class c where c.oid = rel.oid and c.relrowsecurity and c.relforcerowsecurity) $$,
  'every table in public and private has RLS enabled and forced');
select is((select count(*)::int from pg_policies where policyname like '%\_require\_mfa'), 15,
  'the restrictive access policy (a session of a Firebase account) exists on the 13 tables, the history and the operation ledger');
select is_empty(
  $$ select tablename from pg_policies where policyname like '%\_require\_mfa' and permissive <> 'RESTRICTIVE' $$,
  'every MFA policy is restrictive');

-- Effective table privileges against the allow-list -------------------------------
select is_empty(
  $$ select name || ':' || p from rel, priv where has_table_privilege('anon', rel.oid, p) $$,
  'anon holds no effective privilege on any relation in public or private');
select is_empty(
  $$ select name || ':' || a.privilege_type from rel, aclexplode(coalesce((select relacl from pg_class where oid = rel.oid), '{}')) a
     where a.grantee = 0 $$,
  'PUBLIC holds no privilege on any relation in public or private');
select set_eq(
  $$ select name || ':' || p from rel, priv where has_table_privilege('authenticated', rel.oid, p) $$,
  $$ select t || ':' || p
     from unnest(array['public.profile', 'public.programme', 'public.device', 'public.measurement_zone']) t,
          unnest(array['SELECT', 'INSERT']) p
     union all
     select t || ':' || p
     from unnest(array['public.prescription', 'public.planned_dose', 'public.administration', 'public.body_reading',
                       'public.measurement_session', 'public.measurement_value', 'public.diary_day',
                       'public.diary_section', 'public.diary_symptom']) t,
          unnest(array['SELECT', 'INSERT']) p
     union all
     select unnest(array['private.change_log:SELECT', 'public.change_log_view:SELECT']) $$,
  'authenticated holds exactly the allowed privileges: select and insert only (updates and deletes go through P8 functions), history read-only');
select is_empty(
  $$ select name || ':' || p from rel, priv where has_table_privilege('history_writer', rel.oid, p)
     and name || ':' || p <> 'private.change_log:INSERT' $$,
  'history_writer can only insert into private.change_log');

-- Sequences, schemas and functions ----------------------------------------------
select is_empty(
  $$ select c.oid::regclass::text || ':' || r
     from pg_class c join pg_namespace n on n.oid = c.relnamespace, unnest(array['anon', 'authenticated']) r
     where n.nspname in ('public', 'private') and c.relkind = 'S'
       and (has_sequence_privilege(r, c.oid, 'USAGE') or has_sequence_privilege(r, c.oid, 'SELECT')
            or has_sequence_privilege(r, c.oid, 'UPDATE')) $$,
  'anon and authenticated hold no privilege on any sequence');
select ok(not has_schema_privilege('anon', 'private', 'USAGE'), 'anon has no USAGE on schema private');
select ok(not has_schema_privilege('authenticated', 'private', 'CREATE')
          and not has_schema_privilege('authenticated', 'public', 'CREATE'),
  'authenticated cannot create objects in public or private');
select set_eq(
  $$ select p.oid::regprocedure::text || ':' || r
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace, unnest(array['anon', 'authenticated']) r
     where n.nspname in ('public', 'private') and has_function_privilege(r, p.oid, 'EXECUTE') $$,
  array['save_change(text,uuid,integer,uuid,jsonb):authenticated', 'delete_row(text,uuid,integer,uuid):authenticated',
        'open_account():authenticated', 'delete_account():authenticated'],
  'only the two write functions and the two account ones are executable, by authenticated only; nothing by anon or PUBLIC');

-- Default privileges for new objects, checked on real objects -------------------
create table public.zz_probe_table (id int);
create table public.zz_probe_parted (id int) partition by range (id);
create view public.zz_probe_view as select 1 as x;
create sequence public.zz_probe_seq;
create function public.zz_probe_fn() returns int language sql as 'select 1';
create function private.zz_probe_private_fn() returns int language sql as 'select 1';
select is_empty(
  $$ select c.relname || ':' || r || ':' || p
     from pg_class c, unnest(array['anon', 'authenticated', 'service_role']) r, priv
     where c.relname in ('zz_probe_table', 'zz_probe_parted', 'zz_probe_view')
       and has_table_privilege(r, c.oid, p) $$,
  'a new table, partitioned table or view gets no privilege for anon, authenticated or service_role');
select is_empty(
  $$ select r from unnest(array['anon', 'authenticated', 'service_role']) r
     where has_sequence_privilege(r, 'public.zz_probe_seq', 'USAGE')
        or has_sequence_privilege(r, 'public.zz_probe_seq', 'SELECT')
        or has_sequence_privilege(r, 'public.zz_probe_seq', 'UPDATE') $$,
  'a new sequence gets no privilege for anon, authenticated or service_role');
select is_empty(
  $$ select f || ':' || r from unnest(array['public.zz_probe_fn()', 'private.zz_probe_private_fn()']) f,
       unnest(array['anon', 'authenticated', 'service_role']) r
     where has_function_privilege(r, f, 'EXECUTE') $$,
  'a new function in public or private is executable by no Data API role, PUBLIC included');

-- Privileged functions and the history role --------------------------------------
select ok(
  (select prosecdef and proconfig @> array['search_path=""'] and proowner = 'history_writer'::regrole
   from pg_proc where oid = 'private.log_change()'::regprocedure),
  'log_change: security definer, empty search_path, owned by history_writer');
select ok(
  (select prosecdef and proconfig @> array['search_path=""'] and proowner = 'postgres'::regrole
   from pg_proc where oid = 'private.account_exists(uuid)'::regprocedure),
  'account_exists: security definer, empty search_path, owned by postgres');
select set_eq(
  $$ select r from unnest(array['anon', 'authenticated', 'service_role', 'history_writer']) r
     where has_function_privilege(r, 'private.account_exists(uuid)', 'EXECUTE') $$,
  array['history_writer'],
  'account_exists is executable by history_writer only');
select ok(
  (select not rolcanlogin and not rolsuper and not rolbypassrls and not rolinherit
          and not rolcreaterole and not rolcreatedb
   from pg_roles where rolname = 'history_writer'),
  'history_writer cannot log in, is not superuser, does not bypass RLS and inherits nothing');
select is_empty(
  $$ select r.rolname from pg_auth_members m join pg_roles r on r.oid = m.roleid
     where m.member = 'history_writer'::regrole $$,
  'history_writer is a member of no other role');
select ok(not has_schema_privilege('history_writer', 'private', 'CREATE'),
  'history_writer cannot create objects in private');
select is_empty(
  $$ select c.oid::regclass::text from pg_class c where c.relowner = 'history_writer'::regrole $$,
  'history_writer owns no table, view or sequence');

select ok(
  (select not rolcanlogin and not rolsuper and not rolbypassrls and not rolcreaterole and not rolcreatedb
   from pg_roles where rolname = 'sync_writer'),
  'sync_writer cannot log in, is not superuser and does not bypass RLS');
select set_eq(
  $$ select r.rolname::text from pg_auth_members m join pg_roles r on r.oid = m.roleid where m.member = 'sync_writer'::regrole $$,
  array['authenticated'],
  'sync_writer is a member of authenticated only, so the same RLS policies apply to it');
-- Audit B-02: a function whose proconfig is null must fail, so coalesce each one and require all three.
select is(
  (select count(*)::int from pg_proc
   where oid in ('public.save_change(text,uuid,integer,uuid,jsonb)'::regprocedure,
                 'public.delete_row(text,uuid,integer,uuid)'::regprocedure,
                 'private.touch_diary_day()'::regprocedure,
                 'private.check_insert()'::regprocedure)
     and prosecdef and coalesce(proconfig @> array['search_path=""'], false) and proowner = 'sync_writer'::regrole),
  4, 'save_change, delete_row, touch_diary_day and check_insert: security definer, empty search_path, owned by sync_writer');
select set_eq(
  $$ select name || ':' || p from rel, priv where has_table_privilege('sync_writer', rel.oid, p) $$,
  $$ select t || ':' || p
     from unnest(array['public.profile', 'public.programme', 'public.device', 'public.measurement_zone']) t,
          unnest(array['SELECT', 'INSERT', 'UPDATE']) p
     union all
     select t || ':' || p
     from unnest(array['public.prescription', 'public.planned_dose', 'public.administration', 'public.body_reading',
                       'public.measurement_session', 'public.measurement_value', 'public.diary_day',
                       'public.diary_section', 'public.diary_symptom']) t,
          unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
     union all
     select unnest(array['private.change_log:SELECT', 'public.change_log_view:SELECT',
                         'private.sync_op:SELECT', 'private.sync_op:INSERT']) $$,
  'sync_writer holds exactly: update on 13 tables, delete on 9, the ledger, and read-only history');

select * from finish();
rollback;
