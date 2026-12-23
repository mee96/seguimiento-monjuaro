-- Delivery 1 constraints (proposal revision 3, sections 3.2 and 3.5; audit M-03, M-04, B-01).
-- Each rule has a positive case and a negative case with the exact error. Synthetic data only.
begin;
\ir setup.inc

select plan(42);

select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;

-- M-03: a planned date can only be covered by its own prescription ---------------
insert into public.prescription (id, medication, dose_mg, interval_days, starts_on, ends_on) values
  ('10000000-0000-4000-8000-0000000000a1', 'Synthetic medication', 2.5, 7, '2026-10-01', '2026-10-31'),
  ('10000000-0000-4000-8000-0000000000a2', 'Synthetic medication', 5, 7, '2026-11-01', null);
insert into public.planned_dose (id, prescription_id, planned_on, source) values
  ('20000000-0000-4000-8000-0000000000a1', '10000000-0000-4000-8000-0000000000a1', '2026-10-05', 'generated'),
  ('20000000-0000-4000-8000-0000000000a2', '10000000-0000-4000-8000-0000000000a2', '2026-11-02', 'generated');
select throws_ok(
  $$ insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, site, side)
     values ('30000000-0000-4000-8000-0000000000a1', '10000000-0000-4000-8000-0000000000a1', '20000000-0000-4000-8000-0000000000a2',
             '2026-11-02 09:00+01', 'Europe/Madrid', 2.5, 'arm', 'left') $$,
  '23503', 'insert or update on table "administration" violates foreign key constraint "administration_planned_dose_fkey"',
  'an administration cannot cover a planned date of another prescription of the same user');
select lives_ok(
  $$ insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, site, side)
     values ('30000000-0000-4000-8000-0000000000a2', '10000000-0000-4000-8000-0000000000a2', '20000000-0000-4000-8000-0000000000a2',
             '2026-11-02 09:00+01', 'Europe/Madrid', 5, 'arm', 'left') $$,
  'an administration can cover a planned date of its own prescription');
select throws_ok(
  $$ insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, site, side)
     values ('30000000-0000-4000-8000-0000000000a3', '10000000-0000-4000-8000-0000000000a2', '20000000-0000-4000-8000-0000000000a2',
             '2026-11-03 09:00+01', 'Europe/Madrid', 5, 'arm', 'right') $$,
  '23505', 'duplicate key value violates unique constraint "administration_user_planned_dose_key"',
  'one administration per planned date');

-- 3.2: the prescribed dose comes from the prescription, never from the app ----------
insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
  values ('30000000-0000-4000-8000-0000000000a4', '10000000-0000-4000-8000-0000000000a2', '2026-11-09 09:00+01', 'Europe/Madrid', 5, 99, 'thigh', 'left');
select is((select prescribed_dose_mg::text from public.administration where id = '30000000-0000-4000-8000-0000000000a4'),
  '5.00', 'a prescribed dose sent by the app is replaced by the prescription''s dose');
select is(pg_temp.upd('administration', '30000000-0000-4000-8000-0000000000a4', '{"prescribed_dose_mg": 7}'), 'saved',
  'precondition: the update itself is accepted');
select is((select prescribed_dose_mg::text from public.administration where id = '30000000-0000-4000-8000-0000000000a4'),
  '5.00', 'the stored prescribed dose cannot be changed by the app');
select is(pg_temp.upd('prescription', '10000000-0000-4000-8000-0000000000a2', '{"dose_mg": 7.5}'), 'saved',
  'precondition: the prescription is changed');
select is((select dose_mg::text from public.prescription where id = '10000000-0000-4000-8000-0000000000a2'), '7.50',
  'precondition: the prescription now has the new dose');
select is(pg_temp.upd('administration', '30000000-0000-4000-8000-0000000000a4', '{"notes": "synthetic note"}'), 'saved',
  'precondition: the administration is edited');
select is((select prescribed_dose_mg::text from public.administration where id = '30000000-0000-4000-8000-0000000000a4'),
  '5.00', 'the prescribed dose keeps its value at the time of the administration');

-- B-01: a different dose needs a non-blank reason -------------------------------
select throws_ok(
  $$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, dose_note, site, side)
     values ('30000000-0000-4000-8000-0000000000a5', '10000000-0000-4000-8000-0000000000a2', '2026-11-16 09:00+01', 'Europe/Madrid', 5, '   ', 'arm', 'left') $$,
  '23514', 'new row for relation "administration" violates check constraint "administration_dose_note_required"',
  'a blank reason for a different dose is rejected');
select throws_ok(
  format($$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, dose_note, site, side)
            values (gen_random_uuid(), '10000000-0000-4000-8000-0000000000a2', '2026-11-16 09:00+01', 'Europe/Madrid', 5, %L, 'arm', 'left') $$, r),
  '23514', 'new row for relation "administration" violates check constraint "administration_dose_note_required"',
  'a reason made only of ' || label || ' is rejected')
from (values (E'\t\n', 'a tab and a line break'), (E' \r\n\t ', 'mixed white space'), ('', 'an empty string')) v(r, label);
select throws_ok(
  $$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, site, side)
     values (gen_random_uuid(), '10000000-0000-4000-8000-0000000000a2', '2026-11-16 09:00+01', 'Europe/Madrid', 5, 'arm', 'left') $$,
  '23514', 'new row for relation "administration" violates check constraint "administration_dose_note_required"',
  'no reason at all (null) for a different dose is rejected');
select lives_ok(
  $$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, dose_note, site, side)
     values ('30000000-0000-4000-8000-0000000000a6', '10000000-0000-4000-8000-0000000000a2', '2026-11-16 09:00+01', 'Europe/Madrid', 5, 'Synthetic reason', 'arm', 'left') $$,
  'a different dose with a reason is accepted');

-- B-01: an administration at most 5 minutes in the future ------------------------
select throws_ok(
  format($$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, site, side)
            values ('30000000-0000-4000-8000-0000000000a7', '10000000-0000-4000-8000-0000000000a2', %L, 'Europe/Madrid', 7.5, 'arm', 'left') $$,
         now() + interval '10 minutes'),
  '23514', 'administered_at cannot be more than 5 minutes in the future', 'an administration 10 minutes ahead is rejected');
select lives_ok(
  format($$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, site, side)
            values ('30000000-0000-4000-8000-0000000000a8', '10000000-0000-4000-8000-0000000000a2', %L, 'Europe/Madrid', 7.5, 'arm', 'left') $$,
         now() + interval '4 minutes'),
  'an administration 4 minutes ahead is accepted (clock skew)');
select throws_ok(
  format($$ select pg_temp.upd('administration', '30000000-0000-4000-8000-0000000000a8', jsonb_build_object('administered_at', %L::timestamptz)) $$,
         now() + interval '1 day'),
  '23514', 'administered_at cannot be more than 5 minutes in the future', 'moving an administration into the future is rejected');

-- B-01: the profile time zone must exist -----------------------------------------
select throws_ok(
  $$ insert into public.profile (id, time_zone) values ('00000000-0000-4000-8000-0000000000a1', 'Mars/Olympus_Mons') $$,
  '23514', 'time_zone must be a valid IANA time zone', 'an unknown time zone is rejected');
select lives_ok(
  $$ insert into public.profile (id, time_zone) values ('00000000-0000-4000-8000-0000000000a1', 'Europe/Madrid') $$,
  'a valid time zone is accepted');
select throws_ok(
  $$ select pg_temp.upd('profile', '00000000-0000-4000-8000-0000000000a1', '{"time_zone": "Europe/Atlantis"}') $$,
  '23514', 'time_zone must be a valid IANA time zone', 'changing to an unknown time zone is rejected');

-- B-01: one active programme per user --------------------------------------------
insert into public.programme (id, starts_on, ends_on) values ('00000000-0000-4000-8000-0000000000a2', '2026-11-01', '2027-05-31');
select throws_ok(
  $$ insert into public.programme (id, starts_on, ends_on) values ('00000000-0000-4000-8000-0000000000a3', '2027-06-01', '2027-12-31') $$,
  '23505', 'duplicate key value violates unique constraint "programme_one_active_per_user"',
  'a second active programme is rejected');
select lives_ok(
  $$ insert into public.programme (id, starts_on, ends_on, active) values ('00000000-0000-4000-8000-0000000000a4', '2026-01-01', '2026-05-31', false) $$,
  'an inactive programme is accepted');

-- B-01: a diary date is not in the future, in the profile's time zone --------------
select throws_ok(
  format($$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000a1', %L) $$,
         (now() at time zone 'Europe/Madrid')::date + 1),
  '23514', 'local_date cannot be in the future', 'tomorrow is rejected');
select lives_ok(
  format($$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000a2', %L) $$,
         (now() at time zone 'Europe/Madrid')::date),
  'today is accepted');
select throws_ok(
  format($$ select pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a2', jsonb_build_object('local_date', %L::date)) $$,
         (now() at time zone 'Europe/Madrid')::date + 30),
  '23514', 'local_date cannot be in the future', 'moving a diary day into the future is rejected');
-- The profile's time zone decides what "today" is. Pago Pago (UTC-11) and Kiritimati (UTC+14)
-- are 25 hours apart, so their dates always differ: the test does not depend on the time it runs.
select is(pg_temp.del('diary_day', '90000000-0000-4000-8000-0000000000a2'), 'deleted', 'precondition: the Madrid day is removed');
select is(pg_temp.upd('profile', '00000000-0000-4000-8000-0000000000a1', '{"time_zone": "Pacific/Pago_Pago"}'), 'saved',
  'precondition: the profile is in Pago Pago');
select throws_ok(
  format($$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000a3', %L) $$,
         (now() at time zone 'Pacific/Kiritimati')::date),
  '23514', 'local_date cannot be in the future', 'today in Kiritimati is still the future in Pago Pago');
select is(pg_temp.upd('profile', '00000000-0000-4000-8000-0000000000a1', '{"time_zone": "Pacific/Kiritimati"}'), 'saved',
  'precondition: the profile is in Kiritimati');
select lives_ok(
  format($$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000a3', %L) $$,
         (now() at time zone 'Pacific/Kiritimati')::date),
  'the same date is accepted once the profile is in Kiritimati');

-- M-04: deleting an account with every table filled leaves the other user intact -----
reset role;
delete from public.administration; delete from public.planned_dose; delete from public.prescription;
delete from public.diary_day; delete from public.programme; delete from public.profile;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
-- Fresh ids: the ids deleted above can no longer be reused (audit A-02).
select pg_temp.seed_user('d1', 'd2');
select is(pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000d1', '{"mood": 4}'), 'saved', 'precondition: A edits a day');
select is(pg_temp.del('diary_symptom', '92000000-0000-4000-8000-0000000000d2'), 'deleted', 'precondition: A deletes a symptom');
reset role;
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b', 'aal2');
set local role authenticated;
select pg_temp.seed_user('c1', 'c2');
select is(pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000c1', '{"mood": 2}'), 'saved', 'precondition: B edits a day');
select is(pg_temp.del('diary_symptom', '92000000-0000-4000-8000-0000000000c2'), 'deleted', 'precondition: B deletes a symptom');
reset role;

create function pg_temp.count_for(tbl text, uid uuid)
returns int
language plpgsql
as $$
declare n int;
begin
  execute format('select count(*) from %s where user_id = %L', tbl, uid) into n;
  return n;
end;
$$;

create function pg_temp.rows_of(uid uuid)
returns table (t text, r jsonb)
language plpgsql
as $$
declare tbl text;
begin
  foreach tbl in array (select array_agg(x) from pg_temp.data_tables() x) loop
    return query execute format('select %L::text, to_jsonb(x) from %s x where x.user_id = %L', tbl, tbl, uid);
  end loop;
  return query select 'change_log'::text, to_jsonb(c) from private.change_log c where c.user_id = uid;
end;
$$;
create temp table rows_before as select * from pg_temp.rows_of('b0000000-0000-4000-8000-00000000000b');
select is((select count(distinct t)::int from rows_before where t <> 'change_log'), 13, 'B has rows in all 13 tables before the deletion');
select is((select count(*)::int from pg_temp.data_tables() t
           where pg_temp.count_for(t, 'a0000000-0000-4000-8000-00000000000a') > 0), 13,
  'A has rows in all 13 tables before the deletion');
select ok((select count(*) from private.change_log where user_id = 'a0000000-0000-4000-8000-00000000000a') > 0
      and (select count(*) from private.change_log where user_id = 'b0000000-0000-4000-8000-00000000000b') > 0,
  'both users have history before the deletion');

delete from auth.users where id = 'a0000000-0000-4000-8000-00000000000a';

select is(
  (select array_agg(t) from pg_temp.data_tables() t
   where pg_temp.count_for(t, 'a0000000-0000-4000-8000-00000000000a') > 0)
  || (select array_agg('change_log'::text) from private.change_log where user_id = 'a0000000-0000-4000-8000-00000000000a'),
  null::text[], 'deleting A leaves no row of A in any table or in the history');
select set_eq(
  $$ select t, r from pg_temp.rows_of('b0000000-0000-4000-8000-00000000000b') $$,
  $$ select t, r from rows_before $$,
  'B keeps every row, with the same ids and content, in every table and in the history');
select is((select count(*)::int from private.change_log where user_id = 'b0000000-0000-4000-8000-00000000000b'), 2,
  'B keeps her 2 history entries and the deletion of A adds none');

select * from finish();
rollback;
