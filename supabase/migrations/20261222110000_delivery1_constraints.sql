-- EVIDENCE MIGRATION: Delivery 1 constraints from technical proposal v2, revision 3
-- (sections 3.2 and 3.5; audit findings M-03 and B-01). Local stack and synthetic data
-- only. Not applied to the real project until the Product Owner approves the schema.
-- New migration instead of editing the merged ones: migrations are never edited after merge.

-- Every rule raises check_violation (23514) with a message that names the rule.

-- M-03: a planned date can only be covered by an administration of its own prescription.
alter table public.planned_dose
  add constraint planned_dose_id_prescription_user_key unique (id, prescription_id, user_id);
alter table public.administration
  drop constraint administration_planned_dose_id_user_id_fkey,
  drop constraint administration_planned_dose_id_key,
  add constraint administration_planned_dose_fkey
    foreign key (planned_dose_id, prescription_id, user_id)
    references public.planned_dose (id, prescription_id, user_id) on delete no action,
  -- Unique per user, so the check cannot reveal that another user's id is in use.
  add constraint administration_user_planned_dose_key unique (user_id, planned_dose_id);

-- B-01: a different dose needs a non-blank reason.
alter table public.administration
  drop constraint administration_check,
  add constraint administration_dose_note_required
    check (dose_mg = prescribed_dose_mg or length(btrim(coalesce(dose_note, ''))) > 0);

-- B-01: one active programme per user.
alter table public.programme add column active boolean not null default true;
create unique index programme_one_active_per_user on public.programme (user_id) where active;

-- Trigger functions run with the caller's rights (security invoker), so RLS applies
-- to the rows they read. They read only the caller's own rows.

-- 3.2: the prescribed dose is copied from the prescription by the server, never taken
-- from the app, and kept as it was at that moment unless the prescription changes.
create function private.set_prescribed_dose()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.prescription_id is not distinct from old.prescription_id then
    new.prescribed_dose_mg := old.prescribed_dose_mg;
    return new;
  end if;
  select p.dose_mg into new.prescribed_dose_mg
  from public.prescription p
  where p.id = new.prescription_id and p.user_id = new.user_id;
  -- An unknown prescription is reported by the foreign key; keep the column non-null until then.
  new.prescribed_dose_mg := coalesce(new.prescribed_dose_mg, new.dose_mg);
  return new;
end;
$$;

-- B-01: an administration is at most 5 minutes in the future.
create function private.check_administered_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.administered_at > now() + interval '5 minutes' then
    raise exception 'administered_at cannot be more than 5 minutes in the future'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- B-01: the profile time zone must exist.
create function private.check_time_zone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = new.time_zone) then
    raise exception 'time_zone must be a valid IANA time zone'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- B-01: a diary date is not after today in the user's time zone (profile, default Europe/Madrid).
create function private.check_diary_date()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  tz text;
begin
  select p.time_zone into tz from public.profile p where p.user_id = new.user_id;
  if new.local_date > (now() at time zone coalesce(tz, 'Europe/Madrid'))::date then
    raise exception 'local_date cannot be in the future'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function private.set_prescribed_dose(), private.check_administered_at(),
  private.check_time_zone(), private.check_diary_date() from public, anon, authenticated;

create trigger set_prescribed_dose before insert or update on public.administration
  for each row execute function private.set_prescribed_dose();
create trigger check_administered_at before insert or update of administered_at on public.administration
  for each row execute function private.check_administered_at();
create trigger check_time_zone before insert or update of time_zone on public.profile
  for each row execute function private.check_time_zone();
create trigger check_diary_date before insert or update of local_date on public.diary_day
  for each row execute function private.check_diary_date();
