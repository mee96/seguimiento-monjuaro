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
--    other. That lock is gone. Every id is now recorded in private.used_id when it is
--    first inserted and stays there while the account exists. An insert of an id that is
--    already recorded is rejected at once, unless the row is still there: then the insert
--    takes a key share lock on that row, which waits for a delete in progress, and goes on
--    to the primary key, so a retried insert with "on conflict (id) do nothing" still works.
--    If the row was deleted meanwhile, the insert is rejected. It never holds anything the
--    delete needs, so they cannot wait for each other.
--
-- Order for every write: the day, then the id. Nothing takes them the other way round.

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

-- Every id ever inserted in the 13 tables, kept while the account exists. Only ids, no
-- health data. Nobody can read it through the Data API; sync_writer may only insert, and
-- only through private.before_insert, which copies the user of a row that RLS has checked.
create table private.used_id (
  table_name text not null,
  id         uuid not null,
  user_id    uuid not null references auth.users (id) on delete cascade,
  primary key (table_name, id)
);
create index used_id_user_id_idx on private.used_id (user_id);
alter table private.used_id enable row level security;
alter table private.used_id force row level security;
revoke all on private.used_id from public, anon, authenticated;
grant insert on private.used_id to sync_writer;
create policy used_id_insert on private.used_id for insert to sync_writer with check (true);

insert into private.used_id (table_name, id, user_id)
select 'profile', id, user_id from public.profile
union all select 'programme', id, user_id from public.programme
union all select 'prescription', id, user_id from public.prescription
union all select 'planned_dose', id, user_id from public.planned_dose
union all select 'administration', id, user_id from public.administration
union all select 'device', id, user_id from public.device
union all select 'body_reading', id, user_id from public.body_reading
union all select 'measurement_zone', id, user_id from public.measurement_zone
union all select 'measurement_session', id, user_id from public.measurement_session
union all select 'measurement_value', id, user_id from public.measurement_value
union all select 'diary_day', id, user_id from public.diary_day
union all select 'diary_section', id, user_id from public.diary_section
union all select 'diary_symptom', id, user_id from public.diary_symptom
union
select c.table_name, c.record_id, c.user_id from private.change_log c where c.operation = 'DELETE'
on conflict do nothing;

-- Runs before the row is written, so before any index entry or foreign key check.
-- Locks in a fixed order: the day of a child first, then the row with the same id.
create function private.before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  live boolean;
begin
  if tg_table_name in ('diary_section', 'diary_symptom') then
    perform 1 from public.diary_day where id = new.day_id for no key update;
  end if;
  insert into private.used_id (table_name, id, user_id)
  values (tg_table_name, new.id, new.user_id)
  on conflict do nothing;
  if not found then
    execute format('select true from public.%I where id = $1 for key share', tg_table_name) into live using new.id;
    if live is null then
      raise exception 'id belongs to a deleted row' using errcode = 'unique_violation';
    end if;
  end if;
  return new;
end;
$$;
grant create on schema private to sync_writer;
alter function private.before_insert() owner to sync_writer;
revoke create on schema private from sync_writer;
revoke execute on function private.before_insert() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']
  loop
    execute format('create trigger before_insert before insert on %s for each row execute function private.before_insert()', t);
  end loop;
end;
$$;
