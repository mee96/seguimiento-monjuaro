-- Sign in with Google, without TOTP codes (Product Owner decision, 30 Dec 2026).
-- Until now a session read and wrote data only with aal2 and a TOTP from the last 30 days
-- (P2). From now on a session is also accepted when it was opened with an OAuth provider in
-- the last 30 days. Google is the only provider to enable in the project; its two-step
-- verification replaces the codes, and the database cannot check that it is turned on.
-- The rest stays as it was:
--   * a password on its own (aal1) still reads nothing and writes nothing;
--   * a token refresh keeps the original timestamp, so after 30 days she signs in again;
--   * a missing, malformed or future timestamp denies access;
--   * every row still needs its owner (the owner policies are not touched).
-- The TOTP path stays because it is the stronger one and the HTTP tests in CI use it with a
-- real Auth server, which cannot sign in to Google.
-- The names (mfa_policy_check, *_require_mfa, require_recent_totp) stay too: they are
-- referenced by earlier migrations and tests, and renaming them would not change any rule.

create or replace function private.mfa_policy_check()
returns text
language sql
immutable
set search_path = ''
as $f$
  select $e$(
    (
      (select auth.jwt() ->> 'aal') = 'aal2'
      and coalesce((
        select max((m ->> 'timestamp')::bigint)
               between extract(epoch from now())::bigint - 2592000
                   and extract(epoch from now())::bigint + 60
        from jsonb_array_elements(
               case when jsonb_typeof((select auth.jwt()) -> 'amr') = 'array'
                    then (select auth.jwt()) -> 'amr' else '[]'::jsonb end) as m
        where m ->> 'method' = 'totp'
          and jsonb_typeof(m -> 'timestamp') = 'number'
          and (m ->> 'timestamp') ~ '^[0-9]{1,12}$'
      ), false)
    )
    or coalesce((
      select max((m ->> 'timestamp')::bigint)
             between extract(epoch from now())::bigint - 2592000
                 and extract(epoch from now())::bigint + 60
      from jsonb_array_elements(
             case when jsonb_typeof((select auth.jwt()) -> 'amr') = 'array'
                  then (select auth.jwt()) -> 'amr' else '[]'::jsonb end) as m
      where m ->> 'method' = 'oauth'
        and jsonb_typeof(m -> 'timestamp') = 'number'
        and (m ->> 'timestamp') ~ '^[0-9]{1,12}$'
    ), false)
  )$e$;
$f$;
revoke execute on function private.mfa_policy_check() from public, anon, authenticated;

-- The rule is written into each policy when it is created, so the 15 of them are rewritten:
-- 13 data tables, the history and the operation ledger. Any other number stops the migration.
do $do$
declare
  p record;
  n int := 0;
begin
  for p in
    select schemaname, tablename, policyname, with_check is not null as has_check
    from pg_catalog.pg_policies
    where schemaname in ('public', 'private') and policyname like '%\_require\_mfa'
  loop
    execute format('alter policy %I on %I.%I using %s', p.policyname, p.schemaname, p.tablename,
                   private.mfa_policy_check()
                   || case when p.has_check then ' with check ' || private.mfa_policy_check() else '' end);
    n := n + 1;
  end loop;
  if n <> 15 then
    raise exception 'expected 15 access policies, found %', n;
  end if;
end;
$do$;

-- save_change and delete_row call this first, so they follow the same rule.
do $do$
begin
  execute format($f$
    create or replace function private.require_recent_totp()
    returns void
    language plpgsql
    stable
    set search_path = ''
    as $b$
    begin
      if not coalesce(%s, false) then
        raise exception 'a sign-in from the last 30 days is required' using errcode = 'insufficient_privilege';
      end if;
    end;
    $b$ $f$, private.mfa_policy_check());
end;
$do$;
revoke execute on function private.require_recent_totp() from public, anon, authenticated;
grant execute on function private.require_recent_totp() to sync_writer;

-- The insert trigger holds a copy of the rule too. Same body as in
-- 20261223090000_lock_order_late_parent.sql.
do $do$
begin
  execute format($f$
create or replace function private.check_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $body$
declare
  live boolean;
  has_day boolean := true;
begin
  if tg_when = 'AFTER' then
    if exists (select 1 from private.change_log c
               where c.record_id = new.id and c.table_name = tg_table_name and c.operation = 'DELETE') then
      raise exception 'id belongs to a deleted row' using errcode = 'unique_violation';
    end if;
    return null;
  end if;
  if tg_table_name in ('diary_section', 'diary_symptom') then
    perform 1 from public.diary_day where id = new.day_id for no key update;
    has_day := found;
  end if;
  execute format('select true from public.%%I where id = $1 for key share', tg_table_name) into live using new.id;
  if live is null and exists (select 1 from private.change_log c
                              where c.record_id = new.id and c.table_name = tg_table_name and c.operation = 'DELETE') then
    raise exception 'id belongs to a deleted row' using errcode = 'unique_violation';
  end if;
  if not has_day and new.user_id = (select auth.uid()) and %s then
    raise exception 'insert or update on table "%%" violates foreign key constraint "%%_day_id_user_id_fkey"',
      tg_table_name, tg_table_name using errcode = 'foreign_key_violation';
  end if;
  return new;
end;
$body$;
$f$, private.mfa_policy_check());
end;
$do$;
revoke execute on function private.check_insert() from public, anon, authenticated;
