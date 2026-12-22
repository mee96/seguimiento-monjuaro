-- EVIDENCE MIGRATION: fixes from the independent audit of PRs 29 and 31 (A-01, A-02, M-01, M-02).
-- Local stack and synthetic data only. Not applied to the real project until approved.
-- Merged migrations stay as they are; every change is made here.

-- M-02: a different dose needs a reason with at least one character that is not white space.
-- [[:space:]] also covers tabs and line breaks, which btrim kept.
alter table public.administration
  drop constraint administration_dose_note_required,
  add constraint administration_dose_note_required
    check (dose_mg = prescribed_dose_mg or coalesce(dose_note, '') ~ '[^[:space:]]');

-- M-01: the last operation id on the row is not enough to recognise a retry, and a direct
-- insert could set it. It is replaced by a ledger of processed operations.
do $$
declare t text;
begin
  foreach t in array array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('alter table %s drop column last_op_id', t);
  end loop;
end;
$$;

-- Every operation applied through save_change or delete_row, kept while the account exists.
-- The operation id is unique, so the same id can never be applied twice, even concurrently.
-- It stores a SHA-256 of the changes, never the changes themselves: no second copy of
-- health data, and still enough to tell the same operation from a different one.
create table private.sync_op (
  op_id        uuid primary key,
  user_id      uuid not null references auth.users (id) on delete cascade,
  table_name   text not null,
  row_id       uuid not null,
  kind         text not null check (kind in ('save', 'delete')),
  base_version integer not null,
  changes_sha  bytea,
  applied_at   timestamptz not null default now()
);
create index sync_op_user_id_idx on private.sync_op (user_id);
alter table private.sync_op enable row level security;
alter table private.sync_op force row level security;
revoke all on private.sync_op from public, anon, authenticated;
grant select, insert on private.sync_op to sync_writer;
do $$
begin
  execute format('create policy sync_op_require_mfa on private.sync_op
                    as restrictive for all to sync_writer using %s with check %s',
                 private.mfa_policy_check(), private.mfa_policy_check());
end;
$$;
create policy sync_op_owner_select on private.sync_op
  for select to sync_writer using (user_id = (select auth.uid()));
create policy sync_op_owner_insert on private.sync_op
  for insert to sync_writer with check (user_id = (select auth.uid()));

-- A-02: an id that belonged to a deleted row can never be used again while the account
-- exists, so an old pending operation cannot reach a new row with the same id.
-- Both sides take the same transaction lock on the id, so a concurrent delete and
-- re-insert are serialised and the insert sees the history row of the delete.
create function private.reject_reused_id()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(tg_table_name || ':' || new.id::text, 0));
  if exists (select 1 from private.change_log c
             where c.record_id = new.id and c.table_name = tg_table_name and c.operation = 'DELETE') then
    raise exception 'id belongs to a deleted row' using errcode = 'unique_violation';
  end if;
  return new;
end;
$$;
revoke execute on function private.reject_reused_id() from public, anon, authenticated;

create function private.lock_deleted_id()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(tg_table_name || ':' || old.id::text, 0));
  return null;
end;
$$;
revoke execute on function private.lock_deleted_id() from public, anon, authenticated;

-- A-01 side effect: touching the day only bumps version and updated_at. History keeps previous
-- content, so an update that changes nothing else writes no history row. Same owner as before.
create or replace function private.log_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.account_exists(old.user_id) then
    return null;
  end if;
  if tg_op = 'UPDATE'
     and (to_jsonb(old) - 'version' - 'updated_at') = (to_jsonb(new) - 'version' - 'updated_at') then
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

-- A-01: a diary day and its sections and symptoms are one unit for concurrency. Any insert,
-- update or delete of a section or symptom bumps the version of its day (old and new day if
-- day_id changes), so another device that deletes or edits the day with an older version
-- gets a conflict instead of removing changes it never saw. Owned by sync_writer, which may
-- update diary_day; RLS still applies, so only the owner's day is touched.
create function private.touch_diary_day()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    update public.diary_day set updated_at = now() where id = old.day_id;
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.day_id is distinct from old.day_id) then
    update public.diary_day set updated_at = now() where id = new.day_id;
  end if;
  return null;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('create trigger reject_reused_id before insert on %s for each row execute function private.reject_reused_id()', t);
    execute format('create trigger lock_deleted_id after delete on %s for each row execute function private.lock_deleted_id()', t);
  end loop;
  foreach t in array array['public.diary_section', 'public.diary_symptom']
  loop
    execute format('create trigger touch_diary_day after insert or update or delete on %s for each row execute function private.touch_diary_day()', t);
  end loop;
end;
$$;

-- Locks the diary days that a change to a section or symptom will touch, in a fixed order,
-- before the child row is locked. A concurrent delete of the day locks the day first too,
-- so the two always wait in the same order and cannot deadlock.
create function private.lock_parent_days(tbl regclass, row_id uuid, changes jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare old_day uuid;
begin
  if tbl not in ('public.diary_section'::regclass, 'public.diary_symptom'::regclass) then
    return;
  end if;
  execute format('select day_id from %s where id = $1', tbl) into old_day using row_id;
  perform 1 from public.diary_day d
   where d.id in (old_day, (changes ->> 'day_id')::uuid)
   order by d.id
   for update;
end;
$$;

create function private.parent_of(tbl regclass, current_row jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when tbl in ('public.diary_section'::regclass, 'public.diary_symptom'::regclass) then
    (select jsonb_build_object('table', 'diary_day', 'id', d.id, 'version', d.version)
     from public.diary_day d where d.id = (current_row ->> 'day_id')::uuid)
  end;
$$;

-- jsonb text output is canonical (keys sorted, no duplicates), so equal changes give equal hashes.
create function private.changes_sha(changes jsonb)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select case when changes is null then null else pg_catalog.sha256(pg_catalog.convert_to(changes::text, 'UTF8')) end;
$$;

-- A retry of an operation already in the ledger is "applied" only if it is the same
-- operation: same user (RLS), table, row, kind, base version and changes. Anything else
-- reusing the id is an error, never a silent success.
create function private.replay(prev private.sync_op, tbl_name text, row_id uuid, op_kind text,
                               base_version integer, changes jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if prev.table_name <> tbl_name or prev.row_id <> row_id or prev.kind <> op_kind
     or prev.base_version <> base_version or prev.changes_sha is distinct from private.changes_sha(changes) then
    raise exception 'op_id was already used for a different change' using errcode = 'invalid_parameter_value';
  end if;
end;
$$;

-- These run inside save_change and delete_row as sync_writer.
grant execute on function private.lock_parent_days(regclass, uuid, jsonb), private.parent_of(regclass, jsonb),
  private.changes_sha(jsonb), private.replay(private.sync_op, text, uuid, text, integer, jsonb) to sync_writer;
revoke execute on function private.lock_parent_days(regclass, uuid, jsonb), private.parent_of(regclass, jsonb),
  private.changes_sha(jsonb), private.replay(private.sync_op, text, uuid, text, integer, jsonb) from public, anon, authenticated;

-- save_change, as before plus:
--   base_version must be 1 or more (M-01);
--   a retry of the same operation returns applied, even after later changes (M-01);
--   the same op_id with anything different is rejected (M-01);
--   for a section or symptom the result carries the new version of its day (A-01).
create or replace function public.save_change(table_name text, id uuid, base_version integer, op_id uuid, changes jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  tbl regclass := private.writable_table(table_name);
  cols text;
  result jsonb;
  current_row jsonb;
  prev private.sync_op;
begin
  if tbl is null then
    raise exception 'unknown table' using errcode = 'invalid_parameter_value';
  end if;
  if base_version is null or op_id is null or id is null then
    raise exception 'id, base_version and op_id are required' using errcode = 'null_value_not_allowed';
  end if;
  if base_version < 1 then
    raise exception 'base_version must be 1 or more' using errcode = 'invalid_parameter_value';
  end if;
  if changes is null or jsonb_typeof(changes) <> 'object' or changes = '{}'::jsonb then
    raise exception 'changes must be a non-empty JSON object' using errcode = 'invalid_parameter_value';
  end if;
  if exists (
    select 1 from jsonb_object_keys(changes) k
    where k in ('id', 'user_id', 'created_at', 'updated_at', 'version')
       or not exists (select 1 from pg_catalog.pg_attribute a
                      where a.attrelid = tbl and a.attname = k and a.attnum > 0 and not a.attisdropped)
  ) then
    raise exception 'changes contains a column that cannot be set' using errcode = 'invalid_parameter_value';
  end if;

  select * into prev from private.sync_op s where s.op_id = save_change.op_id;
  if found then
    perform private.replay(prev, table_name, id, 'save', base_version, changes);
    execute format('select to_jsonb(t) from %s t where t.id = $1', tbl) into current_row using id;
    return jsonb_build_object('status', 'applied', 'row', current_row, 'parent', private.parent_of(tbl, current_row));
  end if;

  perform private.lock_parent_days(tbl, id, changes);
  select string_agg(format('%I = r.%I', k, k), ', ') into cols from jsonb_object_keys(changes) k;
  execute format(
    'update %s t set %s
       from jsonb_populate_record(null::%s, $3) r
      where t.id = $1 and t.version = $2
      returning to_jsonb(t)', tbl, cols, tbl)
    into result using id, base_version, changes;
  if result is not null then
    insert into private.sync_op (op_id, user_id, table_name, row_id, kind, base_version, changes_sha)
    values (op_id, (result ->> 'user_id')::uuid, table_name, id, 'save', base_version, private.changes_sha(changes));
    return jsonb_build_object('status', 'saved', 'row', result, 'parent', private.parent_of(tbl, result));
  end if;

  -- Nothing matched. A concurrent retry of this same operation may have just committed.
  select * into prev from private.sync_op s where s.op_id = save_change.op_id;
  if found then
    perform private.replay(prev, table_name, id, 'save', base_version, changes);
  end if;
  execute format('select to_jsonb(t) from %s t where t.id = $1', tbl) into current_row using id;
  if prev.op_id is not null then
    return jsonb_build_object('status', 'applied', 'row', current_row, 'parent', private.parent_of(tbl, current_row));
  end if;
  if current_row is null then
    return jsonb_build_object('status', 'not_found', 'row', null, 'parent', null);
  end if;
  return jsonb_build_object('status', 'conflict', 'row', current_row, 'parent', private.parent_of(tbl, current_row));
end;
$$;

-- delete_row, as before plus the same rules: base_version 1 or more, a retry of the same
-- delete returns applied, the same op_id for anything else is rejected, and for a section or
-- symptom the result carries the new version of its day.
--   deleted / applied / gone / conflict
create or replace function public.delete_row(table_name text, id uuid, base_version integer, op_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  tbl regclass := private.writable_table(table_name);
  deleted_row jsonb;
  current_row jsonb;
  prev private.sync_op;
begin
  if tbl is null then
    raise exception 'unknown table' using errcode = 'invalid_parameter_value';
  end if;
  if base_version is null or op_id is null or id is null then
    raise exception 'id, base_version and op_id are required' using errcode = 'null_value_not_allowed';
  end if;
  if base_version < 1 then
    raise exception 'base_version must be 1 or more' using errcode = 'invalid_parameter_value';
  end if;

  select * into prev from private.sync_op s where s.op_id = delete_row.op_id;
  if found then
    perform private.replay(prev, table_name, id, 'delete', base_version, null);
    return jsonb_build_object('status', 'applied', 'row', null, 'parent', null);
  end if;

  perform private.lock_parent_days(tbl, id, null);
  execute format('delete from %s t where t.id = $1 and t.version = $2 returning to_jsonb(t)', tbl)
    into deleted_row using id, base_version;
  if deleted_row is not null then
    insert into private.sync_op (op_id, user_id, table_name, row_id, kind, base_version, changes_sha)
    values (op_id, (deleted_row ->> 'user_id')::uuid, table_name, id, 'delete', base_version, null);
    return jsonb_build_object('status', 'deleted', 'row', null, 'parent', private.parent_of(tbl, deleted_row));
  end if;

  select * into prev from private.sync_op s where s.op_id = delete_row.op_id;
  if found then
    perform private.replay(prev, table_name, id, 'delete', base_version, null);
    return jsonb_build_object('status', 'applied', 'row', null, 'parent', null);
  end if;
  execute format('select to_jsonb(t) from %s t where t.id = $1', tbl) into current_row using id;
  if current_row is null then
    return jsonb_build_object('status', 'gone', 'row', null, 'parent', null);
  end if;
  return jsonb_build_object('status', 'conflict', 'row', current_row, 'parent', private.parent_of(tbl, current_row));
end;
$$;

-- touch_diary_day is owned by sync_writer, like the two write functions.
grant create on schema private to sync_writer;
alter function private.touch_diary_day() owner to sync_writer;
revoke create on schema private from sync_writer;
revoke execute on function private.touch_diary_day() from public, anon, authenticated;
revoke execute on function public.save_change(text, uuid, integer, uuid, jsonb), public.delete_row(text, uuid, integer, uuid) from public, anon;
grant execute on function public.save_change(text, uuid, integer, uuid, jsonb), public.delete_row(text, uuid, integer, uuid) to authenticated;
