-- P2, option A (approved by the Product Owner): the permanent policy on the 13 tables
-- and the history requires aal2 AND a TOTP verified at most 30 days ago.
-- Every scenario runs read and insert on every table, and the P8 write functions
-- (the only way to update or delete since P8).
-- That a token refresh keeps the original TOTP timestamp, so only a new TOTP renews
-- access, is tested against the real local Auth server in supabase/tests/api/.
begin;
\ir setup.inc

select plan(51);

-- One row per table and two history entries of user A, created with a fresh TOTP.
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select pg_temp.seed_a();
select pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 4}');
select pg_temp.del('diary_symptom', '92000000-0000-4000-8000-0000000000a2');
reset role;
select pg_temp.snapshot_a();

\ir access_matrix.inc

-- Access with a recent TOTP, up to the exact limit.
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 60);
select * from pg_temp.allowed('TOTP 1 minute old');
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 2592000);
select * from pg_temp.allowed('TOTP exactly 30 days old');
select pg_temp.raw_claims(jsonb_build_object('aal', 'aal2', 'amr', jsonb_build_array(
  jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 40 * 86400),
  jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60))));
select * from pg_temp.allowed('two TOTP entries, the newest is recent');

-- Denial: age over the limit.
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 2592001);
select * from pg_temp.denied('TOTP 30 days and 1 second old');
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 31 * 86400);
select * from pg_temp.denied('TOTP 31 days old');

-- Denial: missing or malformed evidence.
select pg_temp.raw_claims('{"aal": "aal2"}');
select * from pg_temp.denied('aal2 without amr');
select pg_temp.raw_claims('{"aal": "aal2", "amr": "totp"}');
select * from pg_temp.denied('amr is not an array');
select pg_temp.raw_claims(jsonb_build_object('aal', 'aal2', 'amr', jsonb_build_array(
  jsonb_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 60))));
select * from pg_temp.denied('aal2 with no TOTP entry');
select pg_temp.raw_claims(jsonb_build_object('aal', 'aal2', 'amr', jsonb_build_array(
  jsonb_build_object('method', 'totp', 'timestamp', (extract(epoch from now())::bigint - 60)::text))));
select * from pg_temp.denied('TOTP timestamp as text');
select pg_temp.raw_claims(jsonb_build_object('aal', 'aal2', 'amr', jsonb_build_array(
  jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint + 3600))));
select * from pg_temp.denied('TOTP timestamp 1 hour in the future');
select pg_temp.raw_claims(jsonb_build_object('aal', 'aal2', 'amr', jsonb_build_array(
  jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60),
  jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint + 3600))));
select * from pg_temp.denied('a recent and a future TOTP entry');

-- Denial: a recent TOTP entry does not help without aal2.
select pg_temp.raw_claims(jsonb_build_object('aal', 'aal1', 'amr', jsonb_build_array(
  jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60))));
select * from pg_temp.denied('aal1 with a recent TOTP entry');

select * from finish();
rollback;
