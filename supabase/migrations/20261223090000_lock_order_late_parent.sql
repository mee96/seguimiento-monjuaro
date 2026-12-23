-- Issue #36, finding M-01 of the owner's limited check of the fixes.
-- When the day of a section or symptom is still being created by another transaction, the
-- trigger used to find no day to lock and let the insert go on. If the day was committed
-- before the foreign key check, the insert took its index entries first and locked the day
-- last, the opposite order to save_change, and the two could deadlock (40P01).
-- Now an insert whose day the trigger could not lock is refused with the same error the
-- foreign key gives (23503), so the app retries once the day is there. Only a request that
-- would pass RLS is refused here: any other insert goes on and RLS rejects it, as before,
-- before any index entry is written. The history check for a deleted id still runs first.
-- The MFA expression is written into the function when it is created, as in the policies,
-- so sync_writer needs no right on private.mfa_policy_check().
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
