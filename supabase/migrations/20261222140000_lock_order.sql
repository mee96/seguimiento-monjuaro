-- Second check of the audit fixes (issue #36): two deadlocks found under concurrency.
-- Synthetic data only; nothing here is applied to the real project without the owner's yes.
--
-- 1. A change to a section or symptom through save_change locks the day first and then
--    the unique slot of the child. A direct insert of a child took the unique slot first
--    and the day last (foreign key check), so the two could wait for each other. Now an
--    insert of a child locks its day before anything else: the day always comes first.
--
-- 2. A re-insert of a deleted id took a transaction lock on the id before inserting, and
--    the delete took the same lock after deleting the row, so they could wait for each
--    other. That lock is gone. If the row is still there, the insert takes a key share
--    lock on it, which waits for a delete in progress, and goes on to the primary key, so
--    a retried insert with "on conflict (id) do nothing" still works. If the row is not
--    there (or was deleted while waiting), the history decides: an id with a DELETE in the
--    history is rejected. The insert never holds a lock on that id that the delete needs.
--    An insert skipped by another rule (for example "on conflict" on the date) leaves
--    nothing behind, so its id can still be used. The history is checked again after the
--    row is written: an insert that waited on the primary key for another insert of the
--    same id, while a third session deleted that row, would otherwise get through.
--
-- Known risk, accepted and documented: deleting the account locks the user and then the
-- days, while an insert of a section or symptom locks the day and then the user (foreign
-- key check). If both happen at the same moment, PostgreSQL aborts one of them with
-- 40P01: nothing is lost silently, and the app will have to retry. save_change had the same order
-- before this migration.
--
-- Order for the writes of the app: the day, then the row. Deleting the account is the one
-- path that goes the other way (see the known risk above).

do $$
declare t text;
begin
  foreach t in array array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('drop trigger reject_reused_id on %s', t);
    execute format('drop trigger lock_deleted_id on %s', t);
  end loop;
end;
$$;
drop function private.reject_reused_id();
drop function private.lock_deleted_id();

-- Runs before the row is written, so before any index entry or foreign key check, and
-- once more after it (trigger recheck_deleted_id).
-- Locks in a fixed order: the day of a child first, then the row with the same id.
-- Owned by sync_writer: it may lock days, and it reads the history through RLS, so only
-- the user's own rows and history are seen.
create function private.check_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  live boolean;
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
  end if;
  execute format('select true from public.%I where id = $1 for key share', tg_table_name) into live using new.id;
  if live is null and exists (select 1 from private.change_log c
                              where c.record_id = new.id and c.table_name = tg_table_name and c.operation = 'DELETE') then
    raise exception 'id belongs to a deleted row' using errcode = 'unique_violation';
  end if;
  return new;
end;
$$;
grant create on schema private to sync_writer;
alter function private.check_insert() owner to sync_writer;
revoke create on schema private from sync_writer;
revoke execute on function private.check_insert() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('create trigger before_insert before insert on %s for each row execute function private.check_insert()', t);
    execute format('create trigger recheck_deleted_id after insert on %s for each row execute function private.check_insert()', t);
  end loop;
end;
$$;
