-- Accounts in Firebase, data here (Product Owner decision, 30 Dec 2026). What request.prepare()
-- accepts and refuses, and that every account reaches its own rows only. The signature is
-- checked before this, by the Data API: see tests/api.
begin;
\ir setup.inc

select plan(37);

-- Runs request.prepare() on a verified token, as the Data API does: it starts as anon.
create function pg_temp.arrive(uid text, extra jsonb default '{}')
returns text
language plpgsql
as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', (jsonb_build_object(
    'iss', 'https://securetoken.google.com/seguimiento-monju', 'aud', 'seguimiento-monju', 'sub', uid,
    'auth_time', extract(epoch from now())::bigint - 60,
    'firebase', jsonb_build_object('sign_in_provider', 'password')) || extra)::text, true);
  perform request.prepare();
  return current_user;
end;
$$;
grant execute on function pg_temp.arrive(text, jsonb) to anon, authenticated;

-- A new account ------------------------------------------------------------------
select is(pg_temp.arrive('NewUserWithA28CharFirebaseId'), 'authenticated', 'a password token becomes a signed-in request');
select is(auth.uid(), null, 'before opening the account there is no owner id');
select is(pg_temp.try_select('public.diary_day'), '0', 'and it reads nothing');
select throws_ok($$ insert into public.diary_day (id, local_date) values (gen_random_uuid(), '2026-11-02') $$,
  null, null, 'nor writes');
select isnt(public.open_account(), null, 'open_account returns the id of the new account');
select is(pg_temp.arrive('NewUserWithA28CharFirebaseId'), 'authenticated', 'the next request is signed in');
select is(public.open_account(), auth.uid(), 'and owns the same account: opening it again creates nothing');
reset role;
select is((select count(*)::int from private.account), 3, 'one account was created');

-- Each account reaches its own rows only -----------------------------------------
select is(pg_temp.arrive('synthetic-a'), 'authenticated', 'A arrives');
select is(auth.uid(), 'a0000000-0000-4000-8000-00000000000a'::uuid, 'as the owner of her rows');
select lives_ok('select pg_temp.seed_a()', 'A writes in the 13 tables');
select is(pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 4}'), 'saved', 'A saves a change');
select is(pg_temp.arrive('synthetic-b', '{"firebase": {"sign_in_provider": "google.com"}}'), 'authenticated', 'B arrives with Google');
select is((select string_agg(t || pg_temp.try_select(t), ',') from pg_temp.data_tables() t where pg_temp.try_select(t) <> '0'),
  null, 'B reads none of the 13 tables');
select is(pg_temp.try_select('public.change_log_view'), '0', 'B reads no history');
select is(pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 1}'), 'not_found', 'B cannot change A''s day');
select is(pg_temp.del('diary_day', '90000000-0000-4000-8000-0000000000a1'), 'gone', 'B cannot delete it');

-- Tokens that stay anonymous, all with A's id --------------------------------------
select is(pg_temp.arrive('synthetic-a', '{"iss": "https://securetoken.google.com/other"}'), 'anon', 'another issuer');
select is(pg_temp.arrive('synthetic-a', '{"aud": "other"}'), 'anon', 'another audience');
select is(pg_temp.arrive('synthetic-a', '{"aud": ["seguimiento-monju", "other"]}'), 'anon', 'a list of audiences');
select is(pg_temp.arrive('synthetic-a', '{"iss": null}'), 'anon', 'no issuer');
select is(pg_temp.arrive('synthetic-a', '{"firebase": {"sign_in_provider": "anonymous"}}'), 'anon', 'an anonymous Firebase user');
select is(pg_temp.arrive('synthetic-a', '{"firebase": null}'), 'anon', 'no provider');
select is(pg_temp.arrive('synthetic-a', '{"auth_time": "1"}'), 'anon', 'a sign-in time that is not a number');
select is(pg_temp.arrive(''), 'anon', 'an empty user id');
select is(pg_temp.try_select('public.diary_day'), '42501', 'and an anonymous request has no permission on the data');
select throws_ok('select public.open_account()', '42501', null, 'nor can it open an account');
select throws_ok('select public.delete_account()', '42501', null, 'nor delete one');

-- Someone registers an address that is not theirs, and its owner arrives with Google ----
select is(pg_temp.arrive('synthetic-b', jsonb_build_object('auth_time', extract(epoch from now())::bigint - 30,
  'firebase', '{"sign_in_provider": "google.com"}'::jsonb)), 'authenticated', 'the owner of the address arrives with Google');
select is(public.open_account(), 'b0000000-0000-4000-8000-00000000000b'::uuid, 'and gets the account of that address');
select is(pg_temp.arrive('synthetic-b'), 'anon', 'the session opened before with a password no longer works');
select is(pg_temp.arrive('synthetic-b', jsonb_build_object('auth_time', extract(epoch from now())::bigint)),
  'authenticated', 'a later sign-in does');

-- Deleting the account -----------------------------------------------------------
select is(pg_temp.arrive('synthetic-a'), 'authenticated', 'A arrives again');
select lives_ok('select public.delete_account()', 'A deletes her account');
reset role;
select is((select count(*)::int from private.account where firebase_uid in ('synthetic-a', 'synthetic-b')), 1, 'only hers is deleted');
select is((select sum((xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %s', t), false, true, '')))[1]::text::int)::int
           from pg_temp.data_tables() t), 0, 'with every row of the 13 tables');
select is((select count(*)::int from private.change_log) + (select count(*)::int from private.sync_op), 0, 'and its history');

select * from finish();
rollback;
