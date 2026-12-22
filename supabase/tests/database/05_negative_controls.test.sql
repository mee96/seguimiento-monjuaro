-- Negative controls: each protection is broken on purpose inside this transaction and
-- the same probes used by 01-04 must SEE the breakage. If one of these fails, the
-- matching check elsewhere could pass with the protection broken (a false positive).
-- Everything is rolled back. Synthetic data only.
begin;
\ir setup.inc

select plan(11);

select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select pg_temp.seed_a();
select pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 4}');
select pg_temp.del('diary_symptom', '92000000-0000-4000-8000-0000000000a2');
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

-- P8 controls (audit M-03). Each one removes one fix of issue #36 and the probe must see it.
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000f1', '2026-11-25');
insert into public.diary_symptom (id, day_id, category, kind, intensity)
  values ('92000000-0000-4000-8000-0000000000f1', '90000000-0000-4000-8000-0000000000f1', 'pain', 'headache', 1);
reset role;

-- 7. Without the day touch, a stale delete of the day removes a symptom changed after it was read.
drop trigger touch_diary_day on public.diary_symptom;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
create temp table f1 as select version as v from public.diary_day where id = '90000000-0000-4000-8000-0000000000f1';
select public.save_change('diary_symptom', '92000000-0000-4000-8000-0000000000f1', 1, gen_random_uuid(), '{"intensity": 3}');
select is(public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000f1', (select v from f1), gen_random_uuid()) ->> 'status',
  'deleted', 'no day touch: the stale day delete goes through and the probe sees it');
reset role;

-- 8. Without the reuse guard (both of its triggers), a deleted id can be inserted again.
drop trigger before_insert on public.diary_day;
drop trigger recheck_deleted_id on public.diary_day;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select lives_ok(
  $$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000f1', '2026-11-25') $$,
  'no reuse guard: the probe re-creates the deleted id');
reset role;

-- 9. Without the ledger, an identical retry after a later change is a conflict, not applied.
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000f1', 1, '00000000-0000-4000-8000-0000000000f9', '{"mood": 4}');
select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000f1', 2, gen_random_uuid(), '{"mood": 2}');
reset role;
delete from private.sync_op where op_id = '00000000-0000-4000-8000-0000000000f9';
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000f1', 1, '00000000-0000-4000-8000-0000000000f9', '{"mood": 4}') ->> 'status',
  'conflict', 'no ledger entry: the retry probe gets conflict instead of applied');
reset role;

-- 10. A write function that loses its empty search_path is caught by the catalog probe (audit B-02).
alter function public.save_change(text, uuid, integer, uuid, jsonb) reset search_path;
select isnt(
  (select count(*)::int from pg_proc
   where oid in ('public.save_change(text,uuid,integer,uuid,jsonb)'::regprocedure,
                 'public.delete_row(text,uuid,integer,uuid)'::regprocedure,
                 'private.touch_diary_day()'::regprocedure,
                 'private.check_insert()'::regprocedure)
     and prosecdef and coalesce(proconfig @> array['search_path=""'], false) and proowner = 'sync_writer'::regrole),
  4, 'search_path removed: the catalog probe no longer counts 4');

-- 11. A stray MAINTAIN grant (PostgreSQL 17) shows up in the privilege probe (audit B-02).
grant maintain on public.diary_day to authenticated;
select ok(
  exists (select 1 from (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) v(p)
          where p = 'MAINTAIN' and has_table_privilege('authenticated', 'public.diary_day', p)),
  'MAINTAIN grant: effective privilege detected');

select * from finish();
rollback;
