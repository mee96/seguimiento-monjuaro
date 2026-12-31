-- Regressions for the independent audit of PRs 29 and 31 (issue #36). Each block reproduces
-- a finding that passed with the earlier code (A-01, A-02, M-01, M-03) and must now be
-- rejected or reported as a conflict. Synthetic data only.
begin;
\ir setup.inc

select plan(74);

create function pg_temp.ver(tbl text, row_id uuid)
returns int
language plpgsql
as $$
declare v int;
begin
  execute format('select version from public.%I where id = $1', tbl) into v using row_id;
  return v;
end;
$$;
grant execute on function pg_temp.ver(text, uuid) to authenticated, anon;

select pg_temp.claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
select pg_temp.seed_a();

-- A-01: a diary day and its sections and symptoms are one unit ------------------------
create temp table seen as select pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1') as day_v;
select is(public.save_change('diary_symptom', '92000000-0000-4000-8000-0000000000a1', 1, gen_random_uuid(), '{"intensity": 2}') ->> 'status',
  'saved', 'the laptop changes a symptom');
select ok(pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1') > (select day_v from seen),
  'changing a symptom bumps the version of its day');
select is((public.save_change('diary_symptom', '92000000-0000-4000-8000-0000000000a1', 2, gen_random_uuid(), '{"intensity": 3}') -> 'parent' ->> 'version')::int,
  pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1'),
  'the result of a symptom change carries the new version of its day');
select is(public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000a1', (select day_v from seen), gen_random_uuid()) ->> 'status',
  'conflict', 'the phone deleting the day with the version it read gets a conflict (audit A-01)');
select is((select count(*)::int from public.diary_symptom where day_id = '90000000-0000-4000-8000-0000000000a1'), 2,
  'the symptoms the phone never saw are still there');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000a1', (select day_v from seen), gen_random_uuid(), '{"mood": 1}') ->> 'status',
  'conflict', 'editing the day with the version it read is also a conflict');
update pg_temp.seen set day_v = pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1');
insert into public.diary_section (id, day_id, section, state)
  values ('91000000-0000-4000-8000-0000000000b1', '90000000-0000-4000-8000-0000000000a1', 'pain', 'no_symptoms');
select ok(pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1') > (select day_v from seen),
  'inserting a section bumps the version of its day');
update pg_temp.seen set day_v = pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1');
select is(public.delete_row('diary_symptom', '92000000-0000-4000-8000-0000000000a2', 1, gen_random_uuid()) ->> 'status',
  'deleted', 'deleting a symptom');
select ok(pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1') > (select day_v from seen),
  'deleting a symptom bumps the version of its day');
insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000b2', '2026-11-20');
update pg_temp.seen set day_v = pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000b2');
select is(public.save_change('diary_section', '91000000-0000-4000-8000-0000000000b1', 1, gen_random_uuid(),
            '{"day_id": "90000000-0000-4000-8000-0000000000b2"}') ->> 'status', 'saved', 'moving a section to another day');
select ok(pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000b2') > (select day_v from seen),
  'moving a section bumps the version of the new day too');
select is((select count(*)::int from public.change_log_view where table_name = 'diary_day'), 0,
  'bumping the day version alone adds no history entry');
select is(public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000a1', pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000a1'), gen_random_uuid()) ->> 'status',
  'deleted', 'deleting the day with its current version still works and removes its children');
select is((select count(*)::int from public.diary_symptom where day_id = '90000000-0000-4000-8000-0000000000a1'), 0,
  'the children went with the day');

-- A-02: an id that belonged to a deleted row cannot be reused ------------------------
insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
  values ('50000000-0000-4000-8000-0000000000b1', '2026-11-03 08:00+01', '40000000-0000-4000-8000-0000000000a1', 70.1, 'bia');
select is(public.delete_row('body_reading', '50000000-0000-4000-8000-0000000000b1', 1, gen_random_uuid()) ->> 'status',
  'deleted', 'the reading is deleted');
select throws_ok(
  $$ insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
     values ('50000000-0000-4000-8000-0000000000b1', '2026-11-04 08:00+01', '40000000-0000-4000-8000-0000000000a1', 80.0, 'bia') $$,
  '23505', 'id belongs to a deleted row', 're-creating a deleted id is rejected (audit A-02)');
select throws_ok(
  $$ insert into public.diary_symptom (id, day_id, category, kind, intensity)
     values ('92000000-0000-4000-8000-0000000000a1', '90000000-0000-4000-8000-0000000000b2', 'digestive', 'nausea', 1) $$,
  '23505', 'id belongs to a deleted row', 'a symptom removed with its day cannot be re-created with the same id either');
select is(public.save_change('body_reading', '50000000-0000-4000-8000-0000000000b1', 1, gen_random_uuid(), '{"weight_kg": 60}') ->> 'status',
  'not_found', 'an old pending change for the deleted id finds nothing');
select is(public.delete_row('body_reading', '50000000-0000-4000-8000-0000000000b1', 1, gen_random_uuid()) ->> 'status',
  'gone', 'an old pending delete for the deleted id finds nothing');

-- M-01: operation identity ---------------------------------------------------------
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000b2', 0, gen_random_uuid(), '{"mood": 2}') $$,
  '22023', 'base_version must be 1 or more', 'a base version of 0 is rejected');
select throws_ok(
  $$ select public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000b2', -1, gen_random_uuid()) $$,
  '22023', 'base_version must be 1 or more', 'a negative base version is rejected for deletes too');
select throws_ok(
  $$ insert into public.diary_day (id, local_date, last_op_id) values (gen_random_uuid(), '2026-11-21', gen_random_uuid()) $$,
  '42703', null, 'a direct insert cannot set an operation id: the column no longer exists');
create temp table d as select pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000b2') as v;
grant select on pg_temp.d to authenticated;
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000b2', (select v from d),
            '00000000-0000-4000-8000-0000000000e1', '{"mood": 5}') ->> 'status', 'saved', 'operation X saves mood 5');
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000b2', (select v from pg_temp.d),
       '00000000-0000-4000-8000-0000000000e1', '{"mood": 3}') $$,
  '22023', 'op_id was already used for a different change', 'the same operation id with different content is rejected');
select is((select mood::int from public.diary_day where id = '90000000-0000-4000-8000-0000000000b2'), 5,
  'and nothing changed');
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000b2', (select v from pg_temp.d) + 1,
       '00000000-0000-4000-8000-0000000000e1', '{"mood": 5}') $$,
  '22023', 'op_id was already used for a different change', 'the same operation id with another base version is rejected');
select throws_ok(
  $$ select public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000b2', (select v from pg_temp.d),
       '00000000-0000-4000-8000-0000000000e1') $$,
  '22023', 'op_id was already used for a different change', 'a save operation id cannot be reused for a delete');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000b2', (select v from d) + 1,
            gen_random_uuid(), '{"energy": 2}') ->> 'status', 'saved', 'another change happens in between');
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000b2', (select v from d),
            '00000000-0000-4000-8000-0000000000e1', '{"mood": 5}') ->> 'status', 'applied',
  'the identical retry of X after a later change is still applied, not a conflict');
reset role;
select is((select count(*)::int from private.sync_op where op_id = '00000000-0000-4000-8000-0000000000e1'), 1,
  'X is recorded once in the ledger');
select is((select count(*)::int from information_schema.columns
           where table_schema = 'private' and table_name = 'sync_op' and data_type in ('jsonb', 'json', 'text')
             and column_name not in ('table_name', 'kind')), 0,
  'the ledger keeps only a hash of the changes, no second copy of the content');
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
  values ('50000000-0000-4000-8000-0000000000b3', '2026-11-05 08:00+01', '40000000-0000-4000-8000-0000000000a1', 70.3, 'bia');
select is(public.delete_row('body_reading', '50000000-0000-4000-8000-0000000000b3', 1, '00000000-0000-4000-8000-0000000000e2') ->> 'status',
  'deleted', 'delete operation Y');
select is(public.delete_row('body_reading', '50000000-0000-4000-8000-0000000000b3', 1, '00000000-0000-4000-8000-0000000000e2') ->> 'status',
  'applied', 'the same delete retried after a lost response is applied, not gone');
select throws_ok(
  $$ select public.save_change('body_reading', '50000000-0000-4000-8000-0000000000b3', 1, '00000000-0000-4000-8000-0000000000e2', '{"weight_kg": 1}') $$,
  '22023', 'op_id was already used for a different change', 'a delete operation id cannot be reused for a save');

-- M-03: positive saves on every table and deletes on the nine allowed ------------------
reset role;
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b');
set local role authenticated;
select pg_temp.seed_user('c1', 'c2');
create function pg_temp.first_id(tbl text)
returns uuid
language plpgsql
as $$
declare r uuid;
begin
  execute format('select id from %s order by id limit 1', tbl) into r;
  return r;
end;
$$;
grant execute on function pg_temp.first_id(text) to authenticated;
create function pg_temp.touch_col(tbl text)
returns jsonb
language sql
as $$
  select case tbl
    when 'public.profile' then '{"display_name": "Synthetic C"}'
    when 'public.programme' then '{"ends_on": "2027-06-30"}'
    when 'public.prescription' then '{"notes": "synthetic"}'
    when 'public.planned_dose' then '{"planned_on": "2026-11-10"}'
    when 'public.administration' then '{"notes": "synthetic"}'
    when 'public.device' then '{"name": "Synthetic scale 2"}'
    when 'public.body_reading' then '{"weight_kg": 69.9}'
    when 'public.measurement_zone' then '{"name": "Waist 2"}'
    when 'public.measurement_session' then '{"measured_on": "2026-11-03"}'
    when 'public.measurement_value' then '{"value_cm": 80.5}'
    when 'public.diary_day' then '{"mood": 2}'
    when 'public.diary_section' then '{"section_notes": "synthetic"}'
    when 'public.diary_symptom' then '{"intensity": 2}'
  end::jsonb;
$$;
grant execute on function pg_temp.touch_col(text) to authenticated;
select is(public.save_change(split_part(t, '.', 2), pg_temp.first_id(t), pg_temp.ver(split_part(t, '.', 2), pg_temp.first_id(t)),
            gen_random_uuid(), pg_temp.touch_col(t)) ->> 'status',
  'saved', 'save_change works on ' || t)
from pg_temp.data_tables() t;
-- M-03: with the correct version, only authorisation can stop these -----------------
create temp table cv as select pg_temp.ver('diary_day', '90000000-0000-4000-8000-0000000000c1') as v;
grant select on pg_temp.cv to authenticated;
reset role;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
select is(public.save_change('diary_day', '90000000-0000-4000-8000-0000000000c1', (select v from cv), gen_random_uuid(), '{"mood": 1}') ->> 'status',
  'not_found', 'user A with the right version cannot change B''s day');
reset role;
select pg_temp.foreign_claims('b0000000-0000-4000-8000-00000000000b');
set local role authenticated;
select throws_ok(
  $$ select public.delete_row('diary_day', '90000000-0000-4000-8000-0000000000c1', (select v from cv), gen_random_uuid()) $$,
  '42501', null, 'a Supabase Auth session with B''s id and the right version cannot delete her own day, and is told so (S-01)');
reset role;
select set_config('request.jwt.claims', '{"sub": "b0000000-0000-4000-8000-00000000000b", "role": "authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ select public.save_change('diary_day', '90000000-0000-4000-8000-0000000000c1', (select v from cv), gen_random_uuid(), '{"mood": 1}') $$,
  '42501', null, 'B with a token without the Firebase id and the right version cannot change her own day, and is told so (S-01)');
reset role;
select is((select mood::int from public.diary_day where id = '90000000-0000-4000-8000-0000000000c1'), 2,
  'B''s day keeps the value of her own last save (mood 2)');
select is((select count(*)::int from private.sync_op where user_id = 'a0000000-0000-4000-8000-00000000000a'
           and row_id = '90000000-0000-4000-8000-0000000000c1'), 0, 'the rejected attempts left nothing in the ledger');

-- Deletes on the nine tables that allow them, children first.
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b');
set local role authenticated;
select is(public.delete_row(split_part(t, '.', 2), pg_temp.first_id(t), pg_temp.ver(split_part(t, '.', 2), pg_temp.first_id(t)),
            gen_random_uuid()) ->> 'status',
  'deleted', 'delete_row works on ' || t)
from unnest(array['public.measurement_value', 'public.measurement_session', 'public.body_reading',
                  'public.administration', 'public.planned_dose', 'public.prescription',
                  'public.diary_symptom', 'public.diary_section', 'public.diary_day']) with ordinality as x(t, n)
order by n;

reset role;

-- Second check of the audit: lock order (migration 20261222140000). The concurrent cases
-- are in supabase/tests/concurrency; these check the parts a single session can see.
select is(
  (select count(*)::int from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where not t.tgisinternal and t.tgname in ('before_insert', 'recheck_deleted_id')
     and t.tgfoid = 'private.check_insert()'::regprocedure
     and c.oid in (select unnest(array[
       'public.profile', 'public.programme', 'public.prescription', 'public.planned_dose',
       'public.administration', 'public.device', 'public.body_reading', 'public.measurement_zone',
       'public.measurement_session', 'public.measurement_value', 'public.diary_day',
       'public.diary_section', 'public.diary_symptom']::regclass[]))),
  26, 'the insert guard runs before and after every insert on the 13 tables');
select is_empty(
  $$ select tgname from pg_trigger where tgname in ('reject_reused_id', 'lock_deleted_id') $$,
  'the old advisory-lock triggers are gone, so a delete never waits for an id lock');
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b');
set local role authenticated;
insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000e1', '2026-11-28');
select throws_ok(
  $$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000e1', '2026-11-29') $$,
  '23505', 'duplicate key value violates unique constraint "diary_day_pkey"',
  'inserting a live id again fails on its primary key, as before');
select lives_ok(
  $$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000e1', '2026-11-28') on conflict (id) do nothing $$,
  'a retried insert of a live id with on conflict do nothing still does nothing');
insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000e3', '2026-11-28')
  on conflict (user_id, local_date) do nothing;
select lives_ok(
  $$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000e3', '2026-11-27') $$,
  'an insert skipped by another rule leaves its id usable (second check, point 1)');
select pg_temp.foreign_claims('b0000000-0000-4000-8000-00000000000b');
select throws_ok(
  $$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000e2', '2026-11-30') $$,
  '42501', null, 'a Supabase Auth session with B''s id cannot insert');
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b');
select lives_ok(
  $$ insert into public.diary_day (id, local_date) values ('90000000-0000-4000-8000-0000000000e2', '2026-11-30') $$,
  'an id rejected for a Supabase Auth session can be used by B');
reset role;

-- The check after the insert closes the case where an insert waited on the primary key for
-- another insert of the same id while a third session deleted that row. That interleaving
-- cannot be forced, so the check after the insert is tested on its own here.
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
  values ('50000000-0000-4000-8000-0000000000b9', '2026-11-05 08:00+01', '40000000-0000-4000-8000-0000000000a1', 70.1, 'bia');
select public.delete_row('body_reading', '50000000-0000-4000-8000-0000000000b9', 1, gen_random_uuid());
reset role;
alter table public.body_reading disable trigger before_insert;
select pg_temp.claims('a0000000-0000-4000-8000-00000000000a');
set local role authenticated;
select throws_ok(
  $$ insert into public.body_reading (id, measured_at, device_id, weight_kg, method)
     values ('50000000-0000-4000-8000-0000000000b9', '2026-11-06 08:00+01', '40000000-0000-4000-8000-0000000000a1', 70.2, 'bia') $$,
  '23505', 'id belongs to a deleted row', 'the check after the insert rejects a deleted id on its own');
reset role;
alter table public.body_reading enable trigger before_insert;

-- M-01 of the limited check: a child whose day the trigger cannot lock is refused with the
-- foreign key error, before any index entry is written. A request RLS would reject still
-- gets the RLS error, and a refused id stays usable.
create function pg_temp.error_context(statement text) returns text language plpgsql as $f$
declare context text;
begin
  execute statement;
  return 'no error';
exception when others then
  get stacked diagnostics context = pg_exception_context;
  return context;
end;
$f$;
grant execute on function pg_temp.error_context(text) to authenticated;
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b');
set local role authenticated;
select matches(
  pg_temp.error_context($$ insert into public.diary_section (id, day_id, section, state)
     values ('91000000-0000-4000-8000-0000000000e1', '90000000-0000-4000-8000-0000000000ef', 'general', 'as_usual') $$),
  'private\.check_insert\(\)',
  'the refusal comes from the trigger, not from the foreign key check after the index entries');
select throws_ok(
  $$ insert into public.diary_section (id, day_id, section, state)
     values ('91000000-0000-4000-8000-0000000000e1', '90000000-0000-4000-8000-0000000000ef', 'general', 'as_usual') $$,
  '23503', 'insert or update on table "diary_section" violates foreign key constraint "diary_section_day_id_user_id_fkey"',
  'a section for a day that is not there is refused before it takes its slot');
select throws_ok(
  $$ insert into public.diary_symptom (id, day_id, category, kind, intensity)
     values ('92000000-0000-4000-8000-0000000000e1', '90000000-0000-4000-8000-0000000000ef', 'pain', 'headache', 1) $$,
  '23503', 'insert or update on table "diary_symptom" violates foreign key constraint "diary_symptom_day_id_user_id_fkey"',
  'a symptom for a day that is not there is refused the same way');
select pg_temp.foreign_claims('b0000000-0000-4000-8000-00000000000b');
select throws_ok(
  $$ insert into public.diary_section (id, day_id, section, state)
     values ('91000000-0000-4000-8000-0000000000e1', '90000000-0000-4000-8000-0000000000ef', 'general', 'as_usual') $$,
  '42501', null, 'for a Supabase Auth session the same insert still gets the RLS error');
select pg_temp.claims('b0000000-0000-4000-8000-00000000000b');
select lives_ok(
  $$ insert into public.diary_section (id, day_id, section, state)
     values ('91000000-0000-4000-8000-0000000000e1', '90000000-0000-4000-8000-0000000000e1', 'general', 'as_usual') $$,
  'the refused id can be used once the day is there');
reset role;

select * from finish();
rollback;
