-- Check 4 (RLS, FORCE RLS and grants) and the SQL side of check 6 (anonymous access).
-- Evidence for decision P1. Synthetic data only.
begin;
\ir setup.inc

select plan(9);

-- Every table in the exposed schema has RLS enabled and forced.
select is_empty(
  $$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and not (c.relrowsecurity and c.relforcerowsecurity) $$,
  'every public table has RLS enabled and forced');

-- The history table too.
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'private.change_log'::regclass),
  'private.change_log has RLS enabled and forced');

-- anon holds no privilege on any table or view in public or private.
select is_empty(
  $$ select table_schema || '.' || table_name || ':' || privilege_type
     from information_schema.role_table_grants
     where grantee in ('anon', 'PUBLIC') and table_schema in ('public', 'private') $$,
  'anon and PUBLIC hold no table privileges');

-- authenticated holds only select/insert/update/delete, never truncate, references or trigger.
select is_empty(
  $$ select table_schema || '.' || table_name || ':' || privilege_type
     from information_schema.role_table_grants
     where grantee = 'authenticated' and table_schema in ('public', 'private')
       and privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE') $$,
  'authenticated never holds TRUNCATE, REFERENCES or TRIGGER');

-- Tables that are archived instead of deleted grant no DELETE.
select is_empty(
  $$ select table_name from information_schema.role_table_grants
     where grantee = 'authenticated' and table_schema = 'public' and privilege_type = 'DELETE'
       and table_name in ('profile', 'programme', 'device', 'measurement_zone') $$,
  'profile, programme, device and measurement_zone grant no DELETE');

-- History is read-only for users.
select is_empty(
  $$ select table_schema || '.' || table_name || ':' || privilege_type
     from information_schema.role_table_grants
     where grantee = 'authenticated' and table_name in ('change_log', 'change_log_view')
       and privilege_type <> 'SELECT' $$,
  'history is select-only for authenticated');

-- No default privileges from postgres in public grant anything to the Data API roles or PUBLIC.
select is_empty(
  $$ select d.defaclobjtype::text || ':' || case when a.grantee = 0::oid then 'PUBLIC' else a.grantee::regrole::text end || ':' || a.privilege_type
     from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
     where d.defaclrole = 'postgres'::regrole
       and (d.defaclnamespace = 'public'::regnamespace or d.defaclnamespace = 0::oid)
       and (a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole) or a.grantee = 0::oid) $$,
  'no default privileges from postgres reach anon, authenticated, service_role or PUBLIC');

-- None of our functions is executable by anon, authenticated or PUBLIC.
select is_empty(
  $$ select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and (has_function_privilege('anon', p.oid, 'execute')
            or has_function_privilege('authenticated', p.oid, 'execute')) $$,
  'no function in public or private is executable by anon or authenticated');

-- The history trigger function is security definer with an empty search_path.
select ok(
  (select prosecdef and proconfig @> array['search_path=""']
   from pg_proc where oid = 'private.log_change()'::regprocedure),
  'log_change is security definer with search_path empty');

select * from finish();
rollback;
