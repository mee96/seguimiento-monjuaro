-- EVIDENCE for decision P2, option A (not approved): a restrictive policy that
-- requires the newest TOTP in the token (amr claim) to be less than 30 days old.
-- The policy is created inside this test transaction only and rolled back.
-- Whether Supabase Auth keeps or refreshes the TOTP timestamp is tested separately
-- against the real Auth server in supabase/tests/api/.
begin;
\ir setup.inc

select plan(4);

create policy diary_day_require_recent_totp on public.diary_day
  as restrictive for all to authenticated
  using (
    exists (
      select 1
      from jsonb_array_elements(coalesce((select auth.jwt()) -> 'amr', '[]'::jsonb)) as m
      where m ->> 'method' = 'totp'
        and (m ->> 'timestamp')::bigint > extract(epoch from now() - interval '30 days')
    )
  );

select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 60);
set local role authenticated;
insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000a1', '2027-01-02');
select is((select count(*)::int from public.diary_day), 1, 'TOTP 1 minute old: rows visible');

reset role;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 29 * 86400);
set local role authenticated;
select is((select count(*)::int from public.diary_day), 1, 'TOTP 29 days old: rows visible');

reset role;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 31 * 86400);
set local role authenticated;
select is((select count(*)::int from public.diary_day), 0, 'TOTP 31 days old: 0 rows until TOTP is entered again');
with u as (update public.diary_day set mood = 2 returning 1)
  select is((select count(*)::int from u), 0, 'TOTP 31 days old: updates affect 0 rows');

reset role;
select * from finish();
rollback;
