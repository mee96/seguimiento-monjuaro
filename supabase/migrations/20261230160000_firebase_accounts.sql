-- Accounts in Firebase Authentication, data in Supabase (Product Owner decision, 30 Dec 2026).
-- It replaces P2 (aal2 and a TOTP from the last 30 days). How a request is recognised:
--   1. the Data API checks the signature of the Firebase token. Firebase puts no `role` in it,
--      so the request starts as anon, which has no privilege on any table;
--   2. request.prepare(), which runs before every request, accepts only tokens of this Firebase
--      project from a password or Google sign-in, and turns the Firebase user id (text) into
--      the account id (uuid) that owns the rows;
--   3. from there on auth.uid() is that account id, so the owner policies and the P8 functions
--      do not change.
-- If step 2 does not run, or refuses the token, the request reads and writes nothing.
-- Storage and Realtime do not run step 2: they need their own rule before they are used.

-- Links a Firebase user to the owner of the rows. Never exposed: no grants.
create table private.account (
  id           uuid primary key default gen_random_uuid(),
  firebase_uid text not null unique check (char_length(firebase_uid) between 1 and 128),
  -- When the owner of the address first came in with Google. Anyone can register an address that
  -- is not theirs with a password; Firebase gives that user to whoever proves the address with
  -- Google, and the sessions opened before that moment must stop working (seconds since 1970).
  not_before   bigint not null default 0,
  created_at   timestamptz not null default now()
);
alter table private.account enable row level security;
alter table private.account force row level security;
revoke all on private.account from public, anon, authenticated, service_role;

-- Every owner reference moves from auth.users to private.account: 13 data tables, the history
-- and the operation ledger. It fails, changing nothing, if a row of an old account is left.
do $do$
declare
  c record;
  n int := 0;
begin
  for c in
    select conrelid::regclass as tbl, conname
    from pg_catalog.pg_constraint
    where contype = 'f' and confrelid = 'auth.users'::regclass
      and connamespace in ('public'::regnamespace, 'private'::regnamespace)
  loop
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
    execute format('alter table %s add constraint %I foreign key (user_id)
                      references private.account (id) on delete cascade', c.tbl, c.conname);
    n := n + 1;
  end loop;
  if n <> 15 then
    raise exception 'expected 15 owner references, found %', n;
  end if;
end;
$do$;

create or replace function private.account_exists(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.account a where a.id = uid);
$$;

-- Not in the exposed schemas, so none of this can be called through the API.
create schema request;
revoke all on schema request from public;
grant usage on schema request to anon, authenticated, service_role;

-- The Firebase project whose users can sign in. Firebase signs the tokens of every project in
-- the world with the same keys, so the issuer and the audience must be checked too.
create function request.firebase_project()
returns text
language sql
immutable
set search_path = ''
as $$ select 'seguimiento-monju' $$;

-- The account of the token of this request. It takes no argument, so it cannot be asked
-- about anybody else.
create function request.own_account(out id uuid, out not_before bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.not_before from private.account a
  where a.firebase_uid = nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub';
$$;

-- Not security definer: such a function cannot change the role.
create function request.prepare()
returns void
language plpgsql
set search_path = ''
as $$
declare
  claims jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}');
  project text := request.firebase_project();
  own record;
begin
  if claims ->> 'iss' is distinct from 'https://securetoken.google.com/' || project
     or claims ->> 'aud' is distinct from project
     or coalesce(claims ->> 'sub', '') = ''
     or coalesce(claims -> 'firebase' ->> 'sign_in_provider', '') not in ('password', 'google.com')
     or jsonb_typeof(claims -> 'auth_time') is distinct from 'number'
  then
    return;
  end if;
  select * into own from request.own_account();
  if (claims ->> 'auth_time')::numeric < own.not_before then
    return;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated',
    'sub', own.id,
    'firebase_uid', claims ->> 'sub',
    'provider', claims -> 'firebase' ->> 'sign_in_provider',
    'auth_time', claims -> 'auth_time')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;
revoke execute on all functions in schema request from public;
grant execute on all functions in schema request to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'request.prepare';
notify pgrst, 'reload config';

-- The app calls this after signing in. It creates the account the first time and returns its id.
create function public.open_account()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid text := auth.jwt() ->> 'firebase_uid';
  account_id uuid;
begin
  if coalesce(uid, '') = '' then
    raise exception 'a signed-in account is required' using errcode = 'insufficient_privilege';
  end if;
  insert into private.account (firebase_uid) values (uid) on conflict (firebase_uid) do nothing;
  if auth.jwt() ->> 'provider' = 'google.com' then
    update private.account a set not_before = (auth.jwt() ->> 'auth_time')::numeric::bigint
    where a.firebase_uid = uid and a.not_before = 0;
  end if;
  select a.id into account_id from private.account a where a.firebase_uid = uid;
  return account_id;
end;
$$;

-- Deletes the caller's account with every row, its history included. It cannot be undone.
create function public.delete_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid text := auth.jwt() ->> 'firebase_uid';
begin
  if coalesce(uid, '') = '' then
    raise exception 'a signed-in account is required' using errcode = 'insufficient_privilege';
  end if;
  delete from private.account a where a.firebase_uid = uid;
end;
$$;
revoke execute on function public.open_account(), public.delete_account() from public, anon, service_role;
grant execute on function public.open_account(), public.delete_account() to authenticated;

-- The access rule, instead of the TOTP one. Only request.prepare() writes `firebase_uid`, so a
-- session of Supabase Auth has no access. The names (mfa_policy_check, *_require_mfa,
-- require_recent_totp) stay: earlier migrations and tests refer to them.
create or replace function private.mfa_policy_check()
returns text
language sql
immutable
set search_path = ''
as $f$
  select $e$(coalesce((select auth.jwt() ->> 'firebase_uid'), '') <> '')$e$;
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
        raise exception 'a signed-in account is required' using errcode = 'insufficient_privilege';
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
