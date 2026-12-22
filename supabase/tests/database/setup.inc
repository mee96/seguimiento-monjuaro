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

-- Fixed synthetic ids for user A's rows.
-- prescription  p0..., planned dose d0..., administration c0..., device e0..., zone f0...,
-- diary day 90..., section 91..., symptom 92..., body reading 93..., session 94..., value 95...
