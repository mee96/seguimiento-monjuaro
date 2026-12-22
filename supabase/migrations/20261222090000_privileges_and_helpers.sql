-- EVIDENCE MIGRATION for decisions P1, P2 and D8 (technical proposal v2, issue #20).
-- Runs only on the local Supabase stack with synthetic data. It is not an approved
-- schema and must not be applied to the real project until the Product Owner approves.

-- P1: new objects created by `postgres` get no Data API grants. Every grant is explicit.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, service_role;
alter default privileges for role postgres
  revoke execute on functions from public;

-- Internal schema, never exposed through the Data API.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Keeps id, user_id and created_at immutable and bumps version on every update,
-- so a stale update (where version = old value) affects 0 rows.
create function private.set_row_meta()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    new.created_at := now();
    new.updated_at := new.created_at;
    return new;
  end if;
  if new.id is distinct from old.id
     or new.user_id is distinct from old.user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'id, user_id and created_at cannot change'
      using errcode = 'check_violation';
  end if;
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function private.set_row_meta() from public, anon, authenticated;

-- P2 (approved by the Product Owner, option A): every data table and the history
-- require aal2 AND a TOTP verified less than 30 days ago. The newest `totp` entry
-- in the token's `amr` claim must be a whole number of seconds between
-- now - 30 days (inclusive) and now + 60 s (clock skew). A missing or malformed
-- `amr`, no TOTP entry or a timestamp in the future denies access. A token refresh
-- keeps the original timestamp (tests/api), so only a new TOTP renews access.
-- This returns the SQL text once, so every policy uses the same expression.
create function private.mfa_policy_check()
returns text
language sql
immutable
set search_path = ''
as $f$
  select $e$(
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
  )$e$;
$f$;
revoke execute on function private.mfa_policy_check() from public, anon, authenticated;

-- D8: append-only history. record_id has no foreign key, so it survives deletion
-- of the original row. Only deleting the account removes it.
create table private.change_log (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  table_name  text not null,
  record_id   uuid not null,
  operation   text not null check (operation in ('UPDATE', 'DELETE')),
  old_row     jsonb not null,
  old_version integer not null,
  changed_at  timestamptz not null default now(),
  changed_by  uuid
);
create index change_log_user_id_idx on private.change_log (user_id);
create index change_log_record_idx on private.change_log (record_id);

-- Role that owns the trigger function: it can insert history and ask whether an account exists, nothing else.
create role history_writer nologin noinherit;
grant history_writer to postgres;
grant usage on schema private to history_writer;
grant insert on private.change_log to history_writer;

-- postgres can read auth.users but cannot grant it on. This one-purpose helper,
-- owned by postgres, answers only "does this account still exist?" and is
-- executable by history_writer alone.
create function private.account_exists(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.users u where u.id = uid);
$$;
revoke execute on function private.account_exists(uuid) from public, anon, authenticated;
grant execute on function private.account_exists(uuid) to history_writer;

create function private.log_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Account deletion cascades to the data rows: the owner no longer exists,
  -- so writing history would fail on the foreign key and block the deletion.
  if not private.account_exists(old.user_id) then
    return null;
  end if;
  insert into private.change_log (user_id, table_name, record_id, operation, old_row, old_version, changed_by)
  values (
    old.user_id,
    tg_table_name,
    old.id,
    tg_op,
    to_jsonb(old),
    old.version,
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  );
  return null;
end;
$$;
-- Owning a function needs CREATE on its schema only at the moment of the change.
grant create on schema private to history_writer;
alter function private.log_change() owner to history_writer;
revoke create on schema private from history_writer;
revoke execute on function private.log_change() from public, anon, authenticated;

-- Users read their own history only, through RLS (owner + MFA policy), never write it.
alter table private.change_log enable row level security;
alter table private.change_log force row level security;
revoke all on private.change_log from public, anon, authenticated;
grant usage on schema private to authenticated;
grant select on private.change_log to authenticated;

do $$
begin
  execute format('create policy change_log_require_mfa on private.change_log
                    as restrictive for all to authenticated using %s', private.mfa_policy_check());
end;
$$;
create policy change_log_owner_select on private.change_log
  for select to authenticated
  using (user_id = (select auth.uid()));
create policy change_log_writer_insert on private.change_log
  for insert to history_writer
  with check (true);

create view public.change_log_view
with (security_invoker = true)
as
select id, table_name, record_id, operation, old_row, old_version, changed_at
from private.change_log;
revoke all on public.change_log_view from public, anon, authenticated;
grant select on public.change_log_view to authenticated;

-- Applies the standard row-level security template to one data table:
-- RLS + FORCE, no access for anon, explicit grants for authenticated,
-- restrictive MFA policy (aal2 + TOTP under 30 days), owner policies, row meta and history triggers.
create function private.secure_user_table(tbl regclass, allow_delete boolean default true)
returns void
language plpgsql
set search_path = ''
as $$
declare
  t text := tbl::text;
  n text := split_part(tbl::text, '.', 2);
begin
  execute format('alter table %s enable row level security', t);
  execute format('alter table %s force row level security', t);
  execute format('revoke all on %s from public, anon, authenticated', t);
  execute format('grant select, insert, update%s on %s to authenticated',
                 case when allow_delete then ', delete' else '' end, t);
  execute format('create policy %I on %s as restrictive for all to authenticated using %s with check %s',
                 n || '_require_mfa', t, private.mfa_policy_check(), private.mfa_policy_check());
  execute format('create policy %I on %s for select to authenticated using (user_id = (select auth.uid()))',
                 n || '_owner_select', t);
  execute format('create policy %I on %s for insert to authenticated with check (user_id = (select auth.uid()))',
                 n || '_owner_insert', t);
  execute format('create policy %I on %s for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
                 n || '_owner_update', t);
  if allow_delete then
    execute format('create policy %I on %s for delete to authenticated using (user_id = (select auth.uid()))',
                   n || '_owner_delete', t);
  end if;
  execute format('create index %I on %s (user_id)', n || '_user_id_idx', t);
  execute format('create trigger set_row_meta before insert or update on %s for each row execute function private.set_row_meta()', t);
  execute format('create trigger log_change after update or delete on %s for each row execute function private.log_change()', t);
end;
$$;
revoke execute on function private.secure_user_table(regclass, boolean) from public, anon, authenticated;
