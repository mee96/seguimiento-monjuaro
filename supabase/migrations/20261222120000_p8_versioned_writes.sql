-- EVIDENCE MIGRATION: decision P8 (approved), technical proposal 7.2, audit finding A-02.
-- The server, not the app, guarantees D4: no update or delete without the base version.
-- Local stack and synthetic data only. Not applied to the real project until approved.

-- 1. Users can no longer update or delete data rows directly.
do $$
declare t text;
begin
  foreach t in array array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('revoke update, delete on %s from authenticated', t);
    -- Operation id of the last change, so a retry after a lost response is recognised.
    execute format('alter table %s add column last_op_id uuid', t);
  end loop;
end;
$$;

-- 2. The role that owns the two write functions. It inherits authenticated, so the
-- existing RLS policies (owner + MFA) apply to it exactly as to the user, and it
-- gets update and delete on the data tables, nothing else. It cannot log in and
-- does not bypass RLS.
create role sync_writer nologin inherit;
grant authenticated to sync_writer;
grant sync_writer to postgres;
do $$
declare t text;
begin
  foreach t in array array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('grant update on %s to sync_writer', t);
  end loop;
  -- Delete only where users may delete (5.4): not profile, programme, device, measurement_zone.
  foreach t in array array[
    'public.prescription', 'public.planned_dose', 'public.administration', 'public.body_reading',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('grant delete on %s to sync_writer', t);
  end loop;
end;
$$;

-- Tables the app may write through these functions, and columns the app may never set.
create function private.writable_table(name text)
returns regclass
language sql
immutable
set search_path = ''
as $$
  select case when name = any (array[
    'profile', 'programme', 'prescription', 'planned_dose', 'administration', 'device',
    'body_reading', 'measurement_zone', 'measurement_session', 'measurement_value',
    'diary_day', 'diary_section', 'diary_symptom'])
  then ('public.' || name)::regclass end;
$$;
revoke execute on function private.writable_table(text) from public, anon, authenticated;
grant execute on function private.writable_table(text) to sync_writer;

-- 3. save_change: applies `changes` (a JSON object of column -> new value) to one row
-- only if its version is still `base_version`, in a single statement.
-- Returns {"status": ..., "row": ...}:
--   saved     -> written; row is the new server row
--   applied   -> this op_id was already applied (retry after a lost response); row is the server row
--   conflict  -> the row changed since base_version; row is the server row, nothing written
--   not_found -> no row visible to this session (deleted, another user's, or no recent TOTP)
create function public.save_change(table_name text, id uuid, base_version integer, op_id uuid, changes jsonb)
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
begin
  if tbl is null then
    raise exception 'unknown table' using errcode = 'invalid_parameter_value';
  end if;
  if base_version is null or op_id is null or id is null then
    raise exception 'id, base_version and op_id are required' using errcode = 'null_value_not_allowed';
  end if;
  if changes is null or jsonb_typeof(changes) <> 'object' or changes = '{}'::jsonb then
    raise exception 'changes must be a non-empty JSON object' using errcode = 'invalid_parameter_value';
  end if;
  if exists (
    select 1 from jsonb_object_keys(changes) k
    where k in ('id', 'user_id', 'created_at', 'updated_at', 'version', 'last_op_id')
       or not exists (select 1 from pg_catalog.pg_attribute a
                      where a.attrelid = tbl and a.attname = k and a.attnum > 0 and not a.attisdropped)
  ) then
    raise exception 'changes contains a column that cannot be set' using errcode = 'invalid_parameter_value';
  end if;

  select string_agg(format('%I = r.%I', k, k), ', ') into cols from jsonb_object_keys(changes) k;

  execute format(
    'update %s t set %s, last_op_id = $3
       from jsonb_populate_record(null::%s, $4) r
      where t.id = $1 and t.version = $2
      returning to_jsonb(t)', tbl, cols, tbl)
    into result using id, base_version, op_id, changes;
  if result is not null then
    return jsonb_build_object('status', 'saved', 'row', result);
  end if;

  execute format('select to_jsonb(t) from %s t where t.id = $1', tbl) into current_row using id;
  if current_row is null then
    return jsonb_build_object('status', 'not_found', 'row', null);
  end if;
  if current_row ->> 'last_op_id' = op_id::text and (current_row ->> 'version')::int = base_version + 1 then
    return jsonb_build_object('status', 'applied', 'row', current_row);
  end if;
  return jsonb_build_object('status', 'conflict', 'row', current_row);
end;
$$;

-- 4. delete_row: deletes one row only if its version is still `base_version`.
--   deleted   -> deleted now
--   gone      -> no row visible: already deleted (by this op or another device), or not visible
--   conflict  -> the row changed since base_version; row is the server row, nothing deleted
create function public.delete_row(table_name text, id uuid, base_version integer, op_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  tbl regclass := private.writable_table(table_name);
  n integer;
  current_row jsonb;
begin
  if tbl is null then
    raise exception 'unknown table' using errcode = 'invalid_parameter_value';
  end if;
  if base_version is null or op_id is null or id is null then
    raise exception 'id, base_version and op_id are required' using errcode = 'null_value_not_allowed';
  end if;
  execute format('delete from %s t where t.id = $1 and t.version = $2', tbl) using id, base_version;
  get diagnostics n = row_count;
  if n = 1 then
    return jsonb_build_object('status', 'deleted', 'row', null);
  end if;
  execute format('select to_jsonb(t) from %s t where t.id = $1', tbl) into current_row using id;
  if current_row is null then
    return jsonb_build_object('status', 'gone', 'row', null);
  end if;
  return jsonb_build_object('status', 'conflict', 'row', current_row);
end;
$$;

-- Owning a function needs CREATE on its schema only at the moment of the change.
grant create on schema public to sync_writer;
alter function public.save_change(text, uuid, integer, uuid, jsonb) owner to sync_writer;
alter function public.delete_row(text, uuid, integer, uuid) owner to sync_writer;
revoke create on schema public from sync_writer;

revoke execute on function public.save_change(text, uuid, integer, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.delete_row(text, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.save_change(text, uuid, integer, uuid, jsonb) to authenticated;
grant execute on function public.delete_row(text, uuid, integer, uuid) to authenticated;
