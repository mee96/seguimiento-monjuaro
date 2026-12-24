-- Shared helpers for the database tests. Loaded by every test file with \ir.
-- Synthetic users only. Everything runs inside the test transaction and is rolled back.

create extension if not exists pgtap with schema extensions;

-- Two synthetic users: A and B.
insert into auth.users (id, email, aud, role, created_at, updated_at)
values
  ('a0000000-0000-4000-8000-00000000000a', 'user-a@example.test', 'authenticated', 'authenticated', now(), now()),
  ('b0000000-0000-4000-8000-00000000000b', 'user-b@example.test', 'authenticated', 'authenticated', now(), now());

-- Sets the JWT claims PostgREST would set for a request.
-- aal: 'aal1' (password only) or 'aal2' (password + TOTP). totp_age: seconds since TOTP.
create function pg_temp.claims(uid uuid, aal text, totp_age_s bigint default 60)
returns void
language sql
as $$
  select set_config(
    'request.jwt.claims',
    json_build_object(
      'sub', uid,
      'role', 'authenticated',
      'aal', aal,
      'amr', case when aal = 'aal2'
        then json_build_array(
          json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - totp_age_s),
          json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - totp_age_s - 30))
        else json_build_array(
          json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 30))
      end
    )::text,
    true);
$$;

-- Sets arbitrary claims for user A, to test malformed or unusual tokens.
create function pg_temp.raw_claims(extra jsonb)
returns void
language sql
as $$
  select set_config('request.jwt.claims',
    (jsonb_build_object('sub', 'a0000000-0000-4000-8000-00000000000a', 'role', 'authenticated') || extra)::text, true);
$$;

-- The 13 Delivery 1 data tables.
create function pg_temp.data_tables()
returns setof text
language sql
as $$
  select unnest(array[
    'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
    'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
    'public.measurement_session', 'public.measurement_value', 'public.diary_day',
    'public.diary_section', 'public.diary_symptom']);
$$;

-- Matrix helpers. They run with the caller's role and claims (not security definer),
-- so RLS and grants apply exactly as for a Data API request.
-- Each returns a number of rows, or the SQLSTATE of the error it hit.
create function pg_temp.try_select(tbl text)
returns text
language plpgsql
as $$
declare n bigint;
begin
  execute format('select count(*) from %s', tbl) into n;
  return n::text;
exception when others then return sqlstate;
end;
$$;

create function pg_temp.try_update(tbl text)
returns text
language plpgsql
as $$
declare n bigint;
begin
  execute format('with u as (update %s set updated_at = updated_at returning 1) select count(*) from u', tbl) into n;
  return n::text;
exception when others then return sqlstate;
end;
$$;

create function pg_temp.try_delete(tbl text)
returns text
language plpgsql
as $$
declare n bigint;
begin
  execute format('with d as (delete from %s returning 1) select count(*) from d', tbl) into n;
  return n::text;
exception when others then return sqlstate;
end;
$$;

-- Tries to insert a copy of user A's row (with a new id). Needs pg_temp.snapshot_a().
create function pg_temp.try_insert_copy(tbl text)
returns text
language plpgsql
as $$
declare r jsonb;
begin
  select s.row || jsonb_build_object('id', gen_random_uuid()) into r from pg_temp.snap s where s.tbl = try_insert_copy.tbl;
  if r is null then return 'no snapshot'; end if;
  execute format('insert into %s select * from jsonb_populate_record(null::%s, $1)', tbl, tbl) using r;
  return 'inserted';
exception when others then return sqlstate;
end;
$$;

-- The caller (aal2, fresh TOTP) creates one row in every data table, plus a second
-- diary symptom. Ids end in s1 (s2 for the programme and the second symptom).
-- seed_a() gives user A the fixed ids used across the tests.
create function pg_temp.seed_user(s1 text, s2 text)
returns void
language sql
as $$
  insert into public.profile (id, display_name, height_cm) values (('00000000-0000-4000-8000-0000000000' || s1)::uuid, 'Synthetic A', 165);
  insert into public.programme (id, starts_on, ends_on) values (('00000000-0000-4000-8000-0000000000' || s2)::uuid, '2026-11-01', '2027-05-31');
  insert into public.prescription (id, medication, dose_mg, interval_days, starts_on)
    values (('10000000-0000-4000-8000-0000000000' || s1)::uuid, 'Synthetic medication', 2.5, 7, '2026-11-01');
  insert into public.planned_dose (id, prescription_id, planned_on, source)
    values (('20000000-0000-4000-8000-0000000000' || s1)::uuid, ('10000000-0000-4000-8000-0000000000' || s1)::uuid, '2026-11-01', 'generated');
  insert into public.administration (id, prescription_id, planned_dose_id, administered_at, administered_tz, dose_mg, prescribed_dose_mg, site, side)
    values (('30000000-0000-4000-8000-0000000000' || s1)::uuid, ('10000000-0000-4000-8000-0000000000' || s1)::uuid, ('20000000-0000-4000-8000-0000000000' || s1)::uuid,
            '2026-11-01 09:00+01', 'Europe/Madrid', 2.5, 2.5, 'abdomen', 'left');
  insert into public.device (id, name, kind) values (('40000000-0000-4000-8000-0000000000' || s1)::uuid, 'Synthetic scale', 'gym_scale');
  insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
    values (('50000000-0000-4000-8000-0000000000' || s1)::uuid, '2026-11-02 08:00+01', ('40000000-0000-4000-8000-0000000000' || s1)::uuid, 70.0, 'bia');
  insert into public.measurement_zone (id, name, view) values (('60000000-0000-4000-8000-0000000000' || s1)::uuid, 'Waist', 'front');
  insert into public.measurement_session (id, measured_on) values (('70000000-0000-4000-8000-0000000000' || s1)::uuid, '2026-11-02');
  insert into public.measurement_value (id, zone_id, session_id, measured_on, value_cm)
    values (('80000000-0000-4000-8000-0000000000' || s1)::uuid, ('60000000-0000-4000-8000-0000000000' || s1)::uuid, ('70000000-0000-4000-8000-0000000000' || s1)::uuid, '2026-11-02', 80.0);
  insert into public.diary_day (id, local_date, mood) values (('90000000-0000-4000-8000-0000000000' || s1)::uuid, '2026-11-02', 3);
  insert into public.diary_section (id, day_id, section, state) values (('91000000-0000-4000-8000-0000000000' || s1)::uuid, ('90000000-0000-4000-8000-0000000000' || s1)::uuid, 'general', 'as_usual');
  insert into public.diary_symptom (id, day_id, category, kind, intensity) values (('92000000-0000-4000-8000-0000000000' || s1)::uuid, ('90000000-0000-4000-8000-0000000000' || s1)::uuid, 'digestive', 'nausea', 1);
  insert into public.diary_symptom (id, day_id, category, kind, intensity) values (('92000000-0000-4000-8000-0000000000' || s2)::uuid, ('90000000-0000-4000-8000-0000000000' || s1)::uuid, 'digestive', 'reflux', 1);
$$;


create function pg_temp.seed_a()
returns void
language sql
as $$ select pg_temp.seed_user('a1', 'a2'); $$;

-- Copies A's rows as JSON (run as postgres, which bypasses RLS) so the insert
-- attempts in the matrix use complete, valid rows.
create function pg_temp.snapshot_a()
returns void
language plpgsql
as $$
declare t text;
begin
  create temp table snap (tbl text, row jsonb) on commit drop;
  for t in select * from pg_temp.data_tables() loop
    execute format('insert into pg_temp.snap select %L, to_jsonb(x) from %s x where x.user_id = %L limit 1',
                   t, t, 'a0000000-0000-4000-8000-00000000000a');
  end loop;
  grant select on pg_temp.snap to authenticated, anon;
end;
$$;

-- Default privileges revoke EXECUTE from PUBLIC, so the helpers are granted explicitly.
grant execute on all functions in schema pg_temp to authenticated, anon;

-- P8: users change rows only through public.save_change and public.delete_row.
-- These helpers read the caller's current version and pass it as the base version,
-- like an up-to-date app would. They return the function's status.
create function pg_temp.upd(tbl text, row_id uuid, changes jsonb)
returns text
language plpgsql
as $$
declare v int;
begin
  execute format('select version from public.%I where id = $1', tbl) into v using row_id;
  return public.save_change(tbl, row_id, coalesce(v, 1), gen_random_uuid(), changes) ->> 'status';
exception when insufficient_privilege then
  return '42501';
end;
$$;

create function pg_temp.del(tbl text, row_id uuid)
returns text
language plpgsql
as $$
declare v int;
begin
  execute format('select version from public.%I where id = $1', tbl) into v using row_id;
  return public.delete_row(tbl, row_id, coalesce(v, 1), gen_random_uuid()) ->> 'status';
exception when insufficient_privilege then
  return '42501';
end;
$$;
grant execute on function pg_temp.upd(text, uuid, jsonb), pg_temp.del(text, uuid) to authenticated, anon;
