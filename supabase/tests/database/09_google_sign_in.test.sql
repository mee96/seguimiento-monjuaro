-- Sign in with Google (Product Owner decision, 30 Dec 2026): a session opened with an OAuth
-- provider in the last 30 days reads and writes its owner's data without a TOTP. A password
-- on its own still opens nothing. Same matrix as 04: read and insert on the 13 tables, the P8
-- write functions and the history.
begin;
\ir setup.inc

select plan(66);

-- The claims of a session of user A, with one amr entry of the given method and age.
create function pg_temp.amr(method text, age_s bigint)
returns jsonb
language sql
as $$ select jsonb_build_object('method', method, 'timestamp', extract(epoch from now())::bigint - age_s); $$;
create function pg_temp.session(aal text, variadic entries jsonb[])
returns void
language sql
as $$ select pg_temp.raw_claims(jsonb_build_object('aal', aal, 'amr', to_jsonb(entries))); $$;

-- User A creates and changes everything with a Google session, never with a TOTP.
select pg_temp.session('aal1', pg_temp.amr('oauth', 60));
set local role authenticated;
select lives_ok('select pg_temp.seed_a()', 'Google session: inserts a row in all 13 tables');
select is(pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 4}'), 'saved',
  'Google session: save_change saves');
select is(pg_temp.del('diary_symptom', '92000000-0000-4000-8000-0000000000a2'), 'deleted',
  'Google session: delete_row deletes');
select throws_ok(
  $$ insert into public.diary_section (id, day_id, section, state)
     values (gen_random_uuid(), gen_random_uuid(), 'pain', 'as_usual') $$,
  '23503', null, 'Google session: a section without its day gets the foreign key error, so the app retries');
reset role;
select pg_temp.snapshot_a();
\ir access_matrix.inc

-- Access, up to the exact limit.
select pg_temp.session('aal1', pg_temp.amr('oauth', 60));
select * from pg_temp.allowed('Google 1 minute ago');
select pg_temp.session('aal1', pg_temp.amr('oauth', 2592000));
select * from pg_temp.allowed('Google exactly 30 days ago');
select pg_temp.session('aal1', pg_temp.amr('oauth', 40 * 86400), pg_temp.amr('oauth', 60));
select * from pg_temp.allowed('two Google entries, the newest is recent');
select pg_temp.session('aal2', pg_temp.amr('totp', 31 * 86400), pg_temp.amr('oauth', 60));
select * from pg_temp.allowed('an old TOTP does not block a recent Google sign-in');

-- Denial: age, and evidence that is missing, malformed or of another kind.
select pg_temp.session('aal1', pg_temp.amr('oauth', 2592001));
select * from pg_temp.denied('Google 30 days and 1 second ago');
select pg_temp.session('aal1', pg_temp.amr('password', 60));
select * from pg_temp.denied('password only');
select pg_temp.session('aal1', pg_temp.amr('password', 60), pg_temp.amr('oauth', 31 * 86400));
select * from pg_temp.denied('a new password does not renew an old Google sign-in');
select pg_temp.session('aal1', pg_temp.amr('oauth', 31 * 86400), pg_temp.amr('token_refresh', 60));
select * from pg_temp.denied('a token refresh does not renew an old Google sign-in');
select pg_temp.session('aal1', pg_temp.amr('oauth', -3600));
select * from pg_temp.denied('Google 1 hour in the future');
select pg_temp.session('aal1', jsonb_build_object('method', 'oauth', 'timestamp', (extract(epoch from now())::bigint - 60)::text));
select * from pg_temp.denied('Google timestamp as text');
select pg_temp.raw_claims('{"aal": "aal1", "amr": ["oauth"]}');
select * from pg_temp.denied('oauth without a timestamp');
select pg_temp.session('aal1', pg_temp.amr('magiclink', 60), pg_temp.amr('otp', 60), pg_temp.amr('invite', 60),
  pg_temp.amr('recovery', 60), pg_temp.amr('anonymous', 60), pg_temp.amr('oauth_provider/authorization_code', 60));
select * from pg_temp.denied('every other sign-in method');
select pg_temp.raw_claims(jsonb_build_object('aal', 'aal1',
  'amr', jsonb_build_array(pg_temp.amr('password', 60)),
  'user_metadata', jsonb_build_object('amr', jsonb_build_array(pg_temp.amr('oauth', 60)), 'provider', 'google'),
  'app_metadata', jsonb_build_object('provider', 'google', 'providers', jsonb_build_array('google'))));
select * from pg_temp.denied('a password session of a user linked to Google');

-- Isolation: another user with a recent Google session sees and changes nothing of A.
select set_config('request.jwt.claims', jsonb_build_object('sub', 'b0000000-0000-4000-8000-00000000000b',
  'role', 'authenticated', 'aal', 'aal1', 'amr', jsonb_build_array(pg_temp.amr('oauth', 60)))::text, true);
set local role authenticated;
select is(pg_temp.mismatches('select', '0'), '{}', 'user B with Google: reads 0 rows in all 13 tables');
select is(pg_temp.mismatches('insert', '42501'), '{}', 'user B with Google: cannot insert rows owned by A');
select is(pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 1}'), 'not_found',
  'user B with Google: save_change does not find A''s row');
select is(pg_temp.del('diary_day', '90000000-0000-4000-8000-0000000000a1'), 'gone',
  'user B with Google: delete_row does not find A''s row');
select is(pg_temp.try_select('public.change_log_view'), '0', 'user B with Google: reads 0 history entries');
reset role;
select is((select mood::int from public.diary_day where id = '90000000-0000-4000-8000-0000000000a1'), 4,
  'A''s day is unchanged after every denied attempt');

-- Every copy of the rule was rewritten: the 15 policies and the 2 functions that hold it.
select is((select count(*)::int from pg_policies where policyname like '%\_require\_mfa'
             and qual like '%oauth%' and qual like '%totp%'
             and (with_check is null or (with_check like '%oauth%' and with_check like '%totp%'))), 15,
  'the 15 access policies hold the new rule');
select is((select count(*)::int from pg_policies where policyname like '%\_require\_mfa' and with_check is null), 1,
  'only the history policy has no insert rule, because nobody writes it through the API');
select is((select count(*)::int from pg_proc where pronamespace = 'private'::regnamespace
             and proname in ('require_recent_totp', 'check_insert') and prosrc like '%oauth%'), 2,
  'the write functions and the insert trigger hold the new rule');

select * from finish();
rollback;
