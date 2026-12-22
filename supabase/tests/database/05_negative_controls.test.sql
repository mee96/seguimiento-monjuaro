-- Negative controls: each protection is broken on purpose inside this transaction and
-- the same probes used by 01-04 must SEE the breakage. If one of these fails, the
-- matching check elsewhere could pass with the protection broken (a false positive).
-- Everything is rolled back. Synthetic data only.
begin;
\ir setup.inc

select plan(6);

select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select pg_temp.seed_a();
update public.diary_day set mood = 4 where id = '90000000-0000-4000-8000-0000000000a1';
delete from public.diary_symptom where id = '92000000-0000-4000-8000-0000000000a2';
reset role;

-- 1. Without the restrictive MFA policy, a password-only session would read data.
drop policy diary_day_require_mfa on public.diary_day;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal1');
set local role authenticated;
select is(pg_temp.try_select('public.diary_day'), '1', 'broken MFA policy: the aal1 probe sees the row');
reset role;

-- 2. With an aal2-only policy (no TOTP age), a 31-day-old TOTP would read data.
create policy diary_day_aal2_only on public.diary_day as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'aal') = 'aal2');
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 31 * 86400);
set local role authenticated;
select is(pg_temp.try_select('public.diary_day'), '1', 'aal2-only policy: the 31-day TOTP probe sees the row');
reset role;

-- 3. With an open history policy, user B would read A's history.
drop policy change_log_owner_select on private.change_log;
create policy change_log_open on private.change_log for select to authenticated using (true);
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b', 'aal2');
set local role authenticated;
select is(pg_temp.try_select('public.change_log_view'), '2', 'open history policy: the B probe sees A''s 2 entries');
reset role;

-- 4. A stray grant to anon changes the result from permission denied to 0 rows.
grant select on public.profile to anon;
set local role anon;
select is(pg_temp.try_select('public.profile'), '0', 'grant to anon: the anon probe no longer gets 42501');
reset role;

-- 5. A stray TRUNCATE grant shows up as an effective privilege.
grant truncate on public.diary_day to authenticated;
select ok(has_table_privilege('authenticated', 'public.diary_day', 'TRUNCATE'), 'TRUNCATE grant: effective privilege detected');

-- 6. A default privilege to anon reaches new tables.
alter default privileges for role postgres in schema public grant select on tables to anon;
create table public.zz_probe_after_default (id int);
select ok(has_table_privilege('anon', 'public.zz_probe_after_default', 'SELECT'), 'default privilege to anon: new table probe detects it');

select * from finish();
rollback;
