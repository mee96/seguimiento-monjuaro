-- Checks 2a (a session that is not of Firebase), 5 (isolation between two users) and 6 (anonymous access),
-- as a matrix over the 13 Delivery 1 tables and the history, with existing rows of user A
-- (positive controls), so an empty result can only come from RLS or grants.
-- Requests are simulated the way PostgREST runs them: role + JWT claims. Synthetic data only.
begin;
\ir setup.inc

select plan(160);

-- User A creates rows in every table and history (one update, one delete) ---
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
select pg_temp.seed_a();
-- A second planned date with no administration, so the foreign key test below is not
-- masked by the unique planned_dose_id constraint.
insert into public.planned_dose (id, prescription_id, planned_on, source)
  values ('20000000-0000-4000-8000-0000000000a2', '10000000-0000-4000-8000-0000000000a1', '2026-11-08', 'generated');
select pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 4}');
select pg_temp.del('diary_symptom', '92000000-0000-4000-8000-0000000000a2');
reset role;
select pg_temp.snapshot_a();

-- Positive controls: A sees her rows and her history.
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
select is(pg_temp.try_select(t), case when t = 'public.planned_dose' then '2' else '1' end,
  'A reads her rows in ' || t) from pg_temp.data_tables() t;
select is((select count(*)::int from public.change_log_view), 2, 'A reads her 2 history entries');
select is(
  (select array_agg(operation || ':' || table_name order by operation)::text from public.change_log_view),
  '{DELETE:diary_symptom,UPDATE:diary_day}', 'history holds the update and the delete');
select is((select user_id::text from public.prescription), 'a0000000-0000-4000-8000-00000000000a', 'user_id defaults to auth.uid()');

-- Check 2a: a Supabase Auth session with the same id reads and writes nothing --------
reset role;
select pg_temp.foreign_claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
select is(pg_temp.try_select(t), '0', 'Supabase Auth session reads 0 rows in ' || t) from pg_temp.data_tables() t;
select is(pg_temp.try_update(t), '42501', 'Supabase Auth session cannot update ' || t || ' directly (P8)') from pg_temp.data_tables() t;
select is(pg_temp.try_delete(t), '42501', 'Supabase Auth session cannot delete from ' || t || ' directly (P8)') from pg_temp.data_tables() t;
select is(pg_temp.try_insert_copy(t), '42501', 'Supabase Auth session insert rejected by RLS in ' || t) from pg_temp.data_tables() t;
select is((select count(*)::int from public.change_log_view), 0, 'Supabase Auth session reads 0 of her 2 history entries');

-- Check 5: user B cannot reach A's data or history -----------------------
reset role;
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b');
set local role authenticated;
select is(pg_temp.try_select(t), '0', 'B reads 0 of A''s rows in ' || t) from pg_temp.data_tables() t;
select is(pg_temp.try_update(t), '42501', 'B cannot update ' || t || ' directly (P8)') from pg_temp.data_tables() t;
select is(pg_temp.try_delete(t), '42501', 'B cannot delete from ' || t || ' directly (P8)') from pg_temp.data_tables() t;
select is(pg_temp.try_insert_copy(t), '42501', 'B cannot insert a row with A''s user_id in ' || t) from pg_temp.data_tables() t;
select is((select count(*)::int from public.change_log_view), 0, 'B reads 0 of A''s 2 history entries (view)');
select is((select count(*)::int from private.change_log), 0, 'B reads 0 of A''s 2 history entries (table)');

-- D3: every composite foreign key rejects a child of B pointing to a parent of A.
insert into public.prescription (id, medication, dose_mg, interval_days, starts_on)
  values ('10000000-0000-4000-8000-0000000000b1', 'Synthetic medication', 2.5, 7, '2026-11-01');
insert into public.measurement_zone (id, name, view) values ('60000000-0000-4000-8000-0000000000b1', 'Waist', 'front');
select throws_ok(
  $$ insert into public.planned_dose (id, prescription_id, planned_on, source)
     values ('20000000-0000-4000-8000-0000000000b1', '10000000-0000-4000-8000-0000000000a1', '2026-11-08', 'manual') $$,
  '23503', 'insert or update on table "planned_dose" violates foreign key constraint "planned_dose_prescription_id_user_id_fkey"',
  'B cannot link a planned dose to A''s prescription');
select throws_ok(
  $$ insert into public.administration (id, prescription_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
     values ('30000000-0000-4000-8000-0000000000b1', '10000000-0000-4000-8000-0000000000a1', '2026-11-08 09:00+01', 'Europe/Madrid', 2.5, 2.5, 'arm', 'left') $$,
  '23503', 'insert or update on table "administration" violates foreign key constraint "administration_prescription_id_user_id_fkey"',
  'B cannot link an administration to A''s prescription');
select throws_ok(
  $$ insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
     values ('30000000-0000-4000-8000-0000000000b2', '10000000-0000-4000-8000-0000000000b1', '20000000-0000-4000-8000-0000000000a2',
             '2026-11-08 09:00+01', 'Europe/Madrid', 2.5, 2.5, 'arm', 'left') $$,
  '23503', 'insert or update on table "administration" violates foreign key constraint "administration_planned_dose_fkey"',
  'B cannot link an administration to A''s planned dose');
select throws_ok(
  $$ insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
     values ('50000000-0000-4000-8000-0000000000b1', '2026-11-02 08:00+01', '40000000-0000-4000-8000-0000000000a1', 60.0, 'bia') $$,
  '23503', 'insert or update on table "body_reading" violates foreign key constraint "body_reading_device_id_user_id_fkey"',
  'B cannot link a body reading to A''s device');
select throws_ok(
  $$ insert into public.measurement_value (id, zone_id, measured_on, value_cm)
     values ('80000000-0000-4000-8000-0000000000b1', '60000000-0000-4000-8000-0000000000a1', '2026-11-02', 70.0) $$,
  '23503', 'insert or update on table "measurement_value" violates foreign key constraint "measurement_value_zone_id_user_id_fkey"',
  'B cannot attach a measurement to A''s zone');
select throws_ok(
  $$ insert into public.measurement_value (id, zone_id, session_id, measured_on, value_cm)
     values ('80000000-0000-4000-8000-0000000000b2', '60000000-0000-4000-8000-0000000000b1', '70000000-0000-4000-8000-0000000000a1', '2026-11-02', 70.0) $$,
  '23503', 'insert or update on table "measurement_value" violates foreign key constraint "measurement_value_session_id_user_id_fkey"',
  'B cannot attach a measurement to A''s session');
select throws_ok(
  $$ insert into public.diary_section (id, day_id, section, state)
     values ('91000000-0000-4000-8000-0000000000b1', '90000000-0000-4000-8000-0000000000a1', 'pain', 'no_symptoms') $$,
  '23503', 'insert or update on table "diary_section" violates foreign key constraint "diary_section_day_id_user_id_fkey"',
  'B cannot attach a diary section to A''s day');
select throws_ok(
  $$ insert into public.diary_symptom (id, day_id, category, kind, intensity)
     values ('92000000-0000-4000-8000-0000000000b1', '90000000-0000-4000-8000-0000000000a1', 'pain', 'headache', 1) $$,
  '23503', 'insert or update on table "diary_symptom" violates foreign key constraint "diary_symptom_day_id_user_id_fkey"',
  'B cannot attach a diary symptom to A''s day');
select throws_ok(
  $$ select public.save_change('prescription', '10000000-0000-4000-8000-0000000000b1', 1, gen_random_uuid(), '{"user_id": "a0000000-0000-4000-8000-00000000000a"}') $$,
  '22023', 'changes contains a column that cannot be set', 'B cannot move her own row to A');

-- Check 6: anonymous requests get permission denied on every table and the history --
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select is(pg_temp.try_select(t), '42501', 'anon select denied on ' || t) from pg_temp.data_tables() t;
select is(pg_temp.try_insert_copy(t), '42501', 'anon insert denied on ' || t) from pg_temp.data_tables() t;
select is(pg_temp.try_select('public.change_log_view'), '42501', 'anon denied on the history view');
select is(pg_temp.try_select('private.change_log'), '42501', 'anon denied on the history table');

reset role;
select * from finish();
rollback;
