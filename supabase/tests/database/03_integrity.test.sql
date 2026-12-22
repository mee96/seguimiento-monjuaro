-- Data-integrity checks for Delivery 1 (technical proposal v2, section 8) and D7/D8.
-- Synthetic data only.
begin;
\ir setup.inc

select plan(18);

select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;

insert into public.prescription (id, medication, dose_mg, interval_days, starts_on)
  values ('10000000-0000-4000-8000-0000000000a1', 'Synthetic medication', 2.5, 7, '2026-11-01');
insert into public.planned_dose (id, prescription_id, planned_on, source) values
  ('20000000-0000-4000-8000-0000000000a1', '10000000-0000-4000-8000-0000000000a1', '2026-11-01', 'generated'),
  ('20000000-0000-4000-8000-0000000000a2', '10000000-0000-4000-8000-0000000000a1', '2026-11-08', 'generated');

-- Retrying the same insert creates one row (client-generated id).
insert into public.diary_day (id, local_date, mood) values ('90000000-0000-4000-8000-0000000000a1', '2026-11-02', 3)
  on conflict (id) do nothing;
insert into public.diary_day (id, local_date, mood) values ('90000000-0000-4000-8000-0000000000a1', '2026-11-02', 3)
  on conflict (id) do nothing;
select is((select count(*)::int from public.diary_day), 1, 'a retried insert creates one row');
select is((select version from public.diary_day), 1, 'a new row starts at version 1');

-- Optimistic concurrency, enforced by the server (D4, P8): see 07_p8_writes for the full set.
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid(), '{"mood": 4}') #>> '{row,version}',
  '2', 'an update with the current version succeeds and bumps the version');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid(), '{"mood": 1}') ->> 'status',
  'conflict', 'an update with a stale version is a conflict');
select is((select mood::int from public.diary_day), 4, 'the stale update did not overwrite the value');

-- id, user_id and created_at cannot change, even for the table owner.
reset role;
select throws_ok(
  $$ update public.diary_day set id = '90000000-0000-4000-8000-0000000000ff' $$,
  '23514', 'id, user_id and created_at cannot change', 'id cannot change');
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;

-- D7: a late administration does not move or remove planned dates.
insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
  values ('30000000-0000-4000-8000-0000000000a1', '10000000-0000-4000-8000-0000000000a1', '20000000-0000-4000-8000-0000000000a1',
          '2026-11-03 20:00+01', 'Europe/Madrid', 2.5, 2.5, 'thigh', 'right');
select is(
  (select array_agg(planned_on order by planned_on)::text from public.planned_dose),
  '{2026-11-01,2026-11-08}', 'planned dates stay as planned after a late administration');
select is((select max(version) from public.planned_dose), 1, 'planned dates were not modified');
select throws_ok(
  $$ insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
     values ('30000000-0000-4000-8000-0000000000a2', '10000000-0000-4000-8000-0000000000a1', '20000000-0000-4000-8000-0000000000a1',
             '2026-11-04 20:00+01', 'Europe/Madrid', 2.5, 2.5, 'arm', 'left') $$,
  '23505', null, 'one administration per planned date');
select throws_ok(
  $$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
     values ('30000000-0000-4000-8000-0000000000a3', '10000000-0000-4000-8000-0000000000a1',
             '2026-11-10 20:00+01', 'Europe/Madrid', 5, 2.5, 'arm', 'left') $$,
  '23514', null, 'a dose different from the prescribed one needs a note');

-- No cascade between data tables: a prescription in use cannot be deleted.
select throws_ok(
  $$ select pg_temp.del('prescription', '10000000-0000-4000-8000-0000000000a1') $$,
  '23503', null, 'a prescription with planned dates or administrations cannot be deleted');

-- D8: history survives deletion of the original rows, including cascaded children.
insert into public.diary_section (id, day_id, section, state) values
  ('91000000-0000-4000-8000-0000000000a1', '90000000-0000-4000-8000-0000000000a1', 'general', 'as_usual'),
  ('91000000-0000-4000-8000-0000000000a2', '90000000-0000-4000-8000-0000000000a1', 'pain', 'no_symptoms');
select pg_temp.del('diary_day', '90000000-0000-4000-8000-0000000000a1');
select pg_temp.del('administration', '30000000-0000-4000-8000-0000000000a1');

select is((select count(*)::int from public.diary_section), 0, 'deleting a day removes its sections');
select is(
  (select count(*)::int from public.change_log_view where operation = 'DELETE'),
  4, 'history keeps the deleted day, its two sections and the administration');
select is(
  (select old_row ->> 'mood' from public.change_log_view where table_name = 'diary_day' and operation = 'UPDATE'),
  '3', 'history keeps the previous value of an update');
select throws_ok(
  $$ insert into private.change_log (user_id, table_name, record_id, operation, old_row, old_version)
     values ('a0000000-0000-4000-8000-00000000000a', 'diary_day', gen_random_uuid(), 'DELETE', '{}', 1) $$,
  '42501', null, 'a user cannot write history directly');
select throws_ok(
  $$ delete from private.change_log $$,
  '42501', null, 'a user cannot delete history');

-- Diary dates are calendar dates: the 25 October 2026 clock change does not move them.
insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000a3', '2026-10-25');
select is((select local_date::text from public.diary_day where id = '90000000-0000-4000-8000-0000000000a3'),
  '2026-10-25', 'a diary date on the clock-change day is stored as entered');

-- Deleting the account completes and leaves no data or history behind.
reset role;
delete from auth.users where id = 'a0000000-0000-4000-8000-00000000000a';
select is(
  (select (select count(*) from public.prescription) + (select count(*) from public.planned_dose)
        + (select count(*) from public.diary_day) + (select count(*) from private.change_log))::int,
  0, 'deleting a synthetic account removes its data and history');

select * from finish();
rollback;
