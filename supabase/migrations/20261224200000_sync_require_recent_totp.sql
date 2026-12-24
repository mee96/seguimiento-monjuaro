-- Audit of the sync engine, S-01: without a recent TOTP, RLS hides every row, so delete_row
-- answered `gone` and save_change `not_found` for a row that still exists. An app that took
-- that answer at its word would drop a pending change. Now both functions refuse such a
-- session with 42501 before reading anything, so `gone` and `not_found` only mean that the
-- row is not there for this user. The bodies are the ones of 20261222130000_audit_fixes.sql
-- with that single check added at the top.

-- The same rule as the MFA policy (P2): aal2 and a TOTP from the last 30 days.
do $do$
begin
  execute format($f$
    create function private.require_recent_totp()
    returns void
    language plpgsql
    stable
    set search_path = ''
    as $b$
    begin
      if not coalesce(%s, false) then
        raise exception 'a TOTP from the last 30 days is required' using errcode = 'insufficient_privilege';
      end if;
    end;
    $b$ $f$, private.mfa_policy_check());
end;
$do$;
revoke execute on function private.require_recent_totp() from public, anon, authenticated;
grant execute on function private.require_recent_totp() to sync_writer;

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
  perform private.require_recent_totp();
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
  perform private.require_recent_totp();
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

-- create or replace keeps the owner (sync_writer) and the grants; restate the grants anyway.
revoke execute on function public.save_change(text, uuid, integer, uuid, jsonb), public.delete_row(text, uuid, integer, uuid) from public, anon;
grant execute on function public.save_change(text, uuid, integer, uuid, jsonb), public.delete_row(text, uuid, integer, uuid) to authenticated;
