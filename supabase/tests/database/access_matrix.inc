-- Access matrix shared by 04 and 09. Needs setup.inc, seed_a() with two history entries and snapshot_a().

-- Tables where the given operation did not return the expected value, as 'table=result'.
-- Empty array = the whole matrix behaved as expected.
create function pg_temp.mismatches(op text, expected text)
returns text[]
language sql
as $$
  select coalesce(array_agg(t || '=' || r) filter (where r is distinct from expected
           and not (op = 'delete' and r = '42501' and expected = '0')), '{}')
  from pg_temp.data_tables() t,
       lateral (select case op
         when 'select' then pg_temp.try_select(t)
         when 'update' then pg_temp.try_update(t)
         when 'delete' then pg_temp.try_delete(t)
         when 'insert' then pg_temp.try_insert_copy(t) end) x(r);
$$;
grant execute on function pg_temp.mismatches(text, text) to authenticated;

-- Runs the denial matrix for the claims currently set: 5 tests.
create function pg_temp.denied(label text)
returns setof text
language plpgsql
as $$
begin
  set local role authenticated;
  return next is(pg_temp.mismatches('select', '0'), '{}', label || ': reads 0 rows in all 13 tables');
  return next is(pg_temp.upd('diary_day', '90000000-0000-4000-8000-0000000000a1', '{"mood": 1}'), '42501',
                 label || ': save_change refuses the session (42501), it does not answer not_found');
  return next is(pg_temp.del('diary_day', '90000000-0000-4000-8000-0000000000a1'), '42501',
                 label || ': delete_row refuses the session (42501), it does not answer gone');
  return next is(pg_temp.mismatches('insert', '42501'), '{}', label || ': every insert rejected by RLS');
  return next is(pg_temp.try_select('public.change_log_view'), '0', label || ': reads 0 history entries');
  reset role;
end;
$$;

-- Runs the access check for the claims currently set: 2 tests.
create function pg_temp.allowed(label text)
returns setof text
language plpgsql
as $$
begin
  set local role authenticated;
  return next is((select count(*)::int from unnest(pg_temp.mismatches('select', '1'))), 0,
                 label || ': reads her row in all 13 tables');
  return next is(pg_temp.try_select('public.change_log_view'), '2', label || ': reads her 2 history entries');
  reset role;
end;
$$;
