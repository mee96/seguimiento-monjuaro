-- Decision P8 (approved): the server enforces D4. Updates and deletes go only through
-- public.save_change and public.delete_row, which require the base version and apply it
-- atomically. Audit A-02: no write path without the check, concurrent devices, stale
-- deletes and retries after a lost response. Synthetic data only.
begin;
\ir setup.inc

select plan(31);

select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select pg_temp.seed_a();

-- No write path without the check -----------------------------------------------
select is(pg_temp.try_update(t), '42501', 'no direct update on ' || t) from pg_temp.data_tables() t where t in ('public.diary_day', 'public.administration');
select is(pg_temp.try_delete(t), '42501', 'no direct delete on ' || t) from pg_temp.data_tables() t where t in ('public.diary_day', 'public.administration');
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', null, gen_random_uuid(), '{"mood": 5}') $$,
  '22004', 'id, base_version and op_id are required', 'an update without a base version is rejected');
select throws_ok(
  $$ select public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000a1', null, gen_random_uuid()) $$,
  '22004', 'id, base_version and op_id are required', 'a delete without a base version is rejected');
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', 1, null, '{"mood": 5}') $$,
  '22004', 'id, base_version and op_id are required', 'an update without an operation id is rejected');
select throws_ok(
  $$ select public.save_change('change_log', '90000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid(), '{"mood": 5}') $$,
  '22023', 'unknown table', 'a table outside the fixed list is rejected');
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid(), '{"version": 99}') $$,
  '22023', 'changes contains a column that cannot be set', 'the version cannot be set by the app');
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid(), '{"not_a_column": 1}') $$,
  '22023', 'changes contains a column that cannot be set', 'an unknown column is rejected');
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid(), '{}') $$,
  '22023', 'changes must be a non-empty JSON object', 'an empty change is rejected');

-- Two devices edit the same row (D4): the second gets a conflict, nothing is overwritten.
create temp table ops (name text primary key, id uuid);
grant select on pg_temp.ops to authenticated;
reset role;
insert into pg_temp.ops values ('phone', gen_random_uuid()), ('laptop', gen_random_uuid());
-- v0 is the day's version both devices read. Inserting its sections and symptoms already
-- bumped it (audit A-01), so it is read, not assumed.
create temp table v0 as select version as v from public.diary_day where id = '90000000-0000-4000-8000-0000000000a1';
grant select on pg_temp.v0 to authenticated;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2');
set local role authenticated;
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select v from v0),
            (select id from pg_temp.ops where name = 'phone'), '{"mood": 5}') ->> 'status',
  'saved', 'phone: saved with the version it read');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select v from v0),
            (select id from pg_temp.ops where name = 'laptop'), '{"mood": 1}') -> 'row' ->> 'mood',
  '5', 'laptop with the same old version: the conflict returns the server row (mood 5)');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select v from v0),
            gen_random_uuid(), '{"mood": 1}') ->> 'status',
  'conflict', 'laptop with the same old version: status is conflict');
select is((select mood::int from public.diary_day), 5, 'the conflicting change did not overwrite the value');
select is((select old_row ->> 'mood' from public.change_log_view where table_name = 'diary_day'), '3',
  'the replaced version is kept in history');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select v from v0) + 1,
            gen_random_uuid(), '{"mood": 1}') ->> 'status',
  'saved', '"keep mine": re-sent with the new base version, it is saved');

-- Retry after a lost response: the same operation is applied once.
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select v from v0) + 2,
            '00000000-0000-4000-8000-00000000c0de', '{"energy": 4}') ->> 'status', 'saved', 'first send: saved');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select v from v0) + 2,
            '00000000-0000-4000-8000-00000000c0de', '{"energy": 4}') ->> 'status', 'applied',
  'the same send again (lost response): applied, not a conflict');
select is((select version from public.diary_day), (select v from v0) + 3, 'the retry did not bump the version again');
select is((select count(*)::int from public.change_log_view where table_name = 'diary_day'), 3,
  'the retry did not add a history entry');

-- Deletes.
select is(public.delete_row('diary_symptom', '92000000-0000-4000-8000-0000000000a1', 7, gen_random_uuid()) ->> 'status',
  'conflict', 'a stale delete is a conflict');
select is((select count(*)::int from public.diary_symptom where id = '92000000-0000-4000-8000-0000000000a1'), 1,
  'the stale delete removed nothing');
select is(public.delete_row('diary_symptom', '92000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid()) ->> 'status',
  'deleted', 'a delete with the current version deletes');
select is(public.delete_row('diary_symptom', '92000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid()) ->> 'status',
  'gone', 'another device deleting the same row afterwards gets gone');
select throws_ok(
  $$ select public.delete_row('profile', '00000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid()) $$,
  '42501', null, 'tables that are archived, not deleted, cannot be deleted through delete_row either');

-- Other sessions, each with the correct current version, so only authorisation stops them.
reset role;
create temp table cur as select version from public.diary_day where id = '90000000-0000-4000-8000-0000000000a1';
grant select on pg_temp.cur to authenticated, anon;
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b', 'aal2');
set local role authenticated;
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select version from pg_temp.cur), gen_random_uuid(), '{"mood": 2}') ->> 'status',
  'not_found', 'B cannot change A''s row through save_change');
select is(public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000a1', (select version from pg_temp.cur), gen_random_uuid()) ->> 'status',
  'gone', 'B cannot delete A''s row through delete_row');
reset role;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a', 'aal2', 31 * 86400);
set local role authenticated;
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select version from pg_temp.cur), gen_random_uuid(), '{"mood": 2}') $$,
  '42501', null, 'A with a 31-day-old TOTP cannot write through save_change, and is told so (P2, S-01)');
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select version from pg_temp.cur), gen_random_uuid(), '{"mood": 2}') $$,
  '42501', null, 'anon cannot execute save_change');
reset role;
select is((select mood::int from public.diary_day), 1, 'A''s row is unchanged by B, the old TOTP and anon');

select * from finish();
rollback;
