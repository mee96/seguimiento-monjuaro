-- Checks 2a (password without TOTP), 5 (isolation between two users) and 6 (anonymous access).
-- Requests are simulated the way PostgREST runs them: role + JWT claims. Synthetic data only.
begin;
\ir setup.inc

select plan(30);

-- User A (aal2) creates one row in every table -------------------------------
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;

insert into public.profile (id, display_name, height_cm) values ('00000000-0000-4000-8000-0000000000a1', 'Synthetic A', 165);
insert into public.programme (id, starts_on, ends_on) values ('00000000-0000-4000-8000-0000000000a2', '2027-01-01', '2027-05-31');
insert into public.prescription (id, medication, dose_mg, interval_days, starts_on)
  values ('10000000-0000-4000-8000-0000000000a1', 'Synthetic medication', 2.5, 7, '2027-01-01');
insert into public.planned_dose (id, prescription_id, planned_on, source)
  values ('20000000-0000-4000-8000-0000000000a1', '10000000-0000-4000-8000-0000000000a1', '2027-01-01', 'generated');
insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
  values ('30000000-0000-4000-8000-0000000000a1', '10000000-0000-4000-8000-0000000000a1', '20000000-0000-4000-8000-0000000000a1',
          '2027-01-01 09:00+01', 'Europe/Madrid', 2.5, 2.5, 'abdomen', 'left');
insert into public.device (id, name, kind) values ('40000000-0000-4000-8000-0000000000a1', 'Synthetic scale', 'gym_scale');
insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
  values ('50000000-0000-4000-8000-0000000000a1', '2027-01-02 08:00+01', '40000000-0000-4000-8000-0000000000a1', 70.0, 'bia');
insert into public.measurement_zone (id, name, view) values ('60000000-0000-4000-8000-0000000000a1', 'Waist', 'front');
insert into public.measurement_session (id, measured_on) values ('70000000-0000-4000-8000-0000000000a1', '2027-01-02');
insert into public.measurement_value (id, zone_id, session_id, measured_on, value_cm)
  values ('80000000-0000-4000-8000-0000000000a1', '60000000-0000-4000-8000-0000000000a1', '70000000-0000-4000-8000-0000000000a1', '2027-01-02', 80.0);
insert into public.diary_day (id, local_date, mood) values ('90000000-0000-4000-8000-0000000000a1', '2027-01-02', 3);
insert into public.diary_section (id, day_id, section, state) values ('91000000-0000-4000-8000-0000000000a1', '90000000-0000-4000-8000-0000000000a1', 'general', 'as_usual');
insert into public.diary_symptom (id, day_id, category, kind, intensity) values ('92000000-0000-4000-8000-0000000000a1', '90000000-0000-4000-8000-0000000000a1', 'digestive', 'nausea', 1);

select is((select count(*)::int from public.diary_day), 1, 'A with aal2 reads her own diary day');
select is((select user_id::text from public.prescription), 'a0000000-0000-4000-8000-00000000000a', 'user_id defaults to auth.uid()');

-- Check 2a: the same user with password only (aal1) reads and writes nothing ---
reset role;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal1');
set local role authenticated;

select is((select count(*)::int from public.profile), 0, 'aal1: profile returns 0 rows');
select is((select count(*)::int from public.prescription), 0, 'aal1: prescription returns 0 rows');
select is((select count(*)::int from public.planned_dose), 0, 'aal1: planned_dose returns 0 rows');
select is((select count(*)::int from public.administration), 0, 'aal1: administration returns 0 rows');
select is((select count(*)::int from public.body_reading), 0, 'aal1: body_reading returns 0 rows');
select is((select count(*)::int from public.measurement_value), 0, 'aal1: measurement_value returns 0 rows');
select is((select count(*)::int from public.diary_day), 0, 'aal1: diary_day returns 0 rows');
select is((select count(*)::int from public.diary_symptom), 0, 'aal1: diary_symptom returns 0 rows');
select is((select count(*)::int from public.change_log_view), 0, 'aal1: history returns 0 rows');
select throws_ok(
  $$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000a9', '2027-01-03') $$,
  '42501', null, 'aal1: insert is rejected');
with u as (update public.diary_day set mood = 5 returning 1) select is((select count(*)::int from u), 0, 'aal1: update affects 0 rows');
with d as (delete from public.administration returning 1) select is((select count(*)::int from d), 0, 'aal1: delete affects 0 rows');

-- Check 5: user B (aal2) cannot reach A's data ------------------------------
reset role;
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b', 'aal2');
set local role authenticated;

select is((select count(*)::int from public.prescription), 0, 'B reads 0 of A''s prescriptions');
select is((select count(*)::int from public.administration), 0, 'B reads 0 of A''s administrations');
select is((select count(*)::int from public.diary_day), 0, 'B reads 0 of A''s diary days');
select is((select count(*)::int from public.body_reading), 0, 'B reads 0 of A''s body readings');
with u as (update public.diary_day set mood = 1 where id = '90000000-0000-4000-8000-0000000000a1' returning 1)
  select is((select count(*)::int from u), 0, 'B updates 0 of A''s rows');
with d as (delete from public.administration where id = '30000000-0000-4000-8000-0000000000a1' returning 1)
  select is((select count(*)::int from d), 0, 'B deletes 0 of A''s rows');
select throws_ok(
  $$ insert into public.diary_day (id, user_id, local_date) values ('90000000-0000-4000-8000-0000000000b9', 'a0000000-0000-4000-8000-00000000000a', '2027-01-05') $$,
  '42501', null, 'B cannot insert a row with A''s user_id');

-- D3: a child of B cannot point to a parent of A (composite foreign key).
insert into public.prescription (id, medication, dose_mg, interval_days, starts_on)
  values ('10000000-0000-4000-8000-0000000000b1', 'Synthetic medication', 2.5, 7, '2027-01-01');
select throws_ok(
  $$ insert into public.planned_dose (id, prescription_id, planned_on, source)
     values ('20000000-0000-4000-8000-0000000000b1', '10000000-0000-4000-8000-0000000000a1', '2027-01-08', 'manual') $$,
  '23503', null, 'B cannot link a planned dose to A''s prescription');
select throws_ok(
  $$ insert into public.diary_section (id, day_id, section, state)
     values ('91000000-0000-4000-8000-0000000000b1', '90000000-0000-4000-8000-0000000000a1', 'pain', 'no_symptoms') $$,
  '23503', null, 'B cannot attach a diary section to A''s day');
select throws_ok(
  $$ insert into public.measurement_value (id, zone_id, measured_on, value_cm)
     values ('80000000-0000-4000-8000-0000000000b1', '60000000-0000-4000-8000-0000000000a1', '2027-01-02', 70.0) $$,
  '23503', null, 'B cannot attach a measurement to A''s zone');
select throws_ok(
  $$ update public.prescription set user_id = 'a0000000-0000-4000-8000-00000000000a' where id = '10000000-0000-4000-8000-0000000000b1' $$,
  null, null, 'B cannot move her own row to A');
select is((select count(*)::int from public.change_log_view), 0, 'B reads none of A''s history');

-- Check 6: anonymous requests get permission denied on every table -------------
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;

select throws_ok($$ select 1 from public.profile $$, '42501', null, 'anon: profile denied');
select throws_ok($$ select 1 from public.administration $$, '42501', null, 'anon: administration denied');
select throws_ok($$ select 1 from public.diary_day $$, '42501', null, 'anon: diary_day denied');
select throws_ok($$ select 1 from public.change_log_view $$, '42501', null, 'anon: history denied');

reset role;
select * from finish();
rollback;
