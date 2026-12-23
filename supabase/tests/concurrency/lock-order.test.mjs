// Lock order under concurrency (issue #36, second check of the audit).
// Each test opens real, separate database sessions and runs their statements in a fixed
// order, waiting until a session is really blocked before the next step. A deadlock shows
// up as SQLSTATE 40P01 in one of the sessions. Synthetic users only; they are deleted at
// the end, and the account deletion removes every row they wrote.
//
// Needs the local Supabase stack (supabase start). Sessions run psql inside the database
// container, so no Postgres client is needed on the host.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const container = execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' })
  .split('\n')
  .find((name) => name.startsWith('supabase_db'));
assert.ok(container, 'the local Supabase database container is running');

let marks = 0;

class Session {
  constructor(name) {
    this.name = name;
    this.out = '';
    this.proc = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-X', '-q', '-A', '-t'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.on('data', (d) => (this.out += d));
    this.proc.stderr.on('data', (d) => (this.out += d));
    this.write(`\\set VERBOSITY verbose\nset application_name = '${name}';\nset lock_timeout = '20s';\n`);
  }

  write(text) {
    this.proc.stdin.write(text);
  }

  // Runs SQL and resolves with what the session printed for it, followed by a line with
  // the SQLSTATE of the last statement and, if it failed, its error message. psql prints
  // errors on another stream, so the error is taken from psql's own variables instead.
  async run(sql) {
    const mark = `__done_${++marks}__`;
    const start = this.out.length;
    this.write(`${sql}\n\\echo ${mark} :SQLSTATE :LAST_ERROR_MESSAGE ${mark}\n`);
    const deadline = Date.now() + 30_000;
    const end = () => this.out.indexOf(mark, this.out.indexOf(mark, start) + mark.length);
    while (end() < 0) {
      if (Date.now() > deadline) throw new Error(`${this.name} did not finish: ${sql}`);
      await sleep(20);
    }
    const first = this.out.indexOf(mark, start);
    const [state, ...message] = this.out.slice(first + mark.length, end()).trim().split(' ');
    const printed = this.out.slice(start, first).replace(/^(ERROR|DETAIL|HINT|CONTEXT|LOCATION|SQL statement|PL\/pgSQL|Process).*\n?/gm, '');
    return state === '00000' ? printed : `${printed}SQLSTATE=${state} ${message.join(' ')}\n`;
  }

  // Starts SQL that is expected to block, and returns the promise of its output.
  start(sql) {
    return this.run(sql);
  }

  close() {
    this.proc.stdin.end();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const admin = new Session('lock_order_admin');
const users = [];

after(async () => {
  for (const id of users) await admin.run(`delete from auth.users where id = '${id}';`);
  admin.close();
});

// Waits until the named session is waiting for a lock held by another session.
async function blocked(name) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const out = await admin.run(
      `select count(*) from pg_stat_activity where application_name = '${name}' and wait_event_type = 'Lock';`,
    );
    if (out.trim() === '1') return;
    await sleep(50);
  }
  throw new Error(`${name} never waited for a lock`);
}

async function newUser() {
  const id = randomUUID();
  users.push(id);
  await admin.run(
    `insert into auth.users (id, email, aud, role, created_at, updated_at)
     values ('${id}', 'lock-${id}@example.test', 'authenticated', 'authenticated', now(), now());`,
  );
  return id;
}

// A session that acts like a Data API request from the user, with a fresh TOTP (aal2).
async function userSession(name, uid) {
  const s = new Session(name);
  await s.run(`select set_config('request.jwt.claims', json_build_object(
      'sub', '${uid}', 'role', 'authenticated', 'aal', 'aal2',
      'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60)))::text, false);
    set role authenticated;`);
  return s;
}

const sqlstate = (out) => out.match(/SQLSTATE=([0-9A-Z]{5})/)?.[1] ?? null;
const lastLine = (out) => out.trim().split('\n').filter(Boolean).at(-1);

test('editing a section and inserting another into the same slot of the day does not deadlock', async () => {
  const uid = await newUser();
  const day = randomUUID();
  const [pain, energy] = [randomUUID(), randomUUID()];
  await admin.run(`insert into public.diary_day (id, user_id, local_date) values ('${day}', '${uid}', '2026-11-01');
    insert into public.diary_section (id, user_id, day_id, section, state) values
      ('${pain}', '${uid}', '${day}', 'pain', 'no_symptoms'),
      ('${energy}', '${uid}', '${day}', 'energy', 'as_usual');`);
  const a = await userSession('lock_order_a1', uid);
  const b = await userSession('lock_order_b1', uid);

  // A (laptop) starts a change of the energy section: the day is now locked by A.
  await a.run(`begin; select public.save_change('diary_section', '${energy}', 1, gen_random_uuid(), '{"state": "recorded"}') ->> 'status';`);
  // B (phone) inserts a new "general" section into the same day and has to wait.
  const insert = b.start(`insert into public.diary_section (id, day_id, section, state)
    values (gen_random_uuid(), '${day}', 'general', 'as_usual');`);
  await blocked('lock_order_b1');
  // A now moves the pain section to "general", the slot B is trying to take.
  const move = await a.run(`select public.save_change('diary_section', '${pain}', 1, gen_random_uuid(), '{"section": "general", "state": "as_usual"}') ->> 'status';`);
  const committed = await a.run('commit;');
  const inserted = await insert;
  a.close();
  b.close();

  assert.notEqual(sqlstate(move), '40P01', `the edit deadlocked: ${move}`);
  assert.notEqual(sqlstate(inserted), '40P01', `the insert deadlocked: ${inserted}`);
  assert.equal(lastLine(move), 'saved', `the edit is saved: ${move}`);
  assert.equal(sqlstate(committed), null, `the edit is committed: ${committed}`);
  assert.equal(sqlstate(inserted), '23505', `the insert hits the unique slot: ${inserted}`);
});

test('editing a symptom and inserting the same symptom into the day does not deadlock', async () => {
  const uid = await newUser();
  const day = randomUUID();
  const [nausea, headache] = [randomUUID(), randomUUID()];
  await admin.run(`insert into public.diary_day (id, user_id, local_date) values ('${day}', '${uid}', '2026-11-02');
    insert into public.diary_symptom (id, user_id, day_id, category, kind, intensity) values
      ('${nausea}', '${uid}', '${day}', 'digestive', 'nausea', 1),
      ('${headache}', '${uid}', '${day}', 'pain', 'headache', 1);`);
  const a = await userSession('lock_order_a2', uid);
  const b = await userSession('lock_order_b2', uid);

  await a.run(`begin; select public.save_change('diary_symptom', '${headache}', 1, gen_random_uuid(), '{"intensity": 2}') ->> 'status';`);
  const insert = b.start(`insert into public.diary_symptom (id, day_id, category, kind, intensity)
    values (gen_random_uuid(), '${day}', 'digestive', 'reflux', 1);`);
  await blocked('lock_order_b2');
  const move = await a.run(`select public.save_change('diary_symptom', '${nausea}', 1, gen_random_uuid(), '{"kind": "reflux"}') ->> 'status';`);
  const committed = await a.run('commit;');
  const inserted = await insert;
  a.close();
  b.close();

  assert.notEqual(sqlstate(move), '40P01', `the edit deadlocked: ${move}`);
  assert.notEqual(sqlstate(inserted), '40P01', `the insert deadlocked: ${inserted}`);
  assert.equal(lastLine(move), 'saved', `the edit is saved: ${move}`);
  assert.equal(sqlstate(committed), null, `the edit is committed: ${committed}`);
  assert.equal(sqlstate(inserted), '23505', `the insert hits the unique symptom: ${inserted}`);
});

// To stop the delete half way through its cascade, a third session holds a lock on one of
// the children. That only makes the slow moment of a real cascade long enough to act in.
test('re-inserting a day id while the day is being deleted does not deadlock', async () => {
  const uid = await newUser();
  const day = randomUUID();
  const child = randomUUID();
  await admin.run(`insert into public.diary_day (id, user_id, local_date) values ('${day}', '${uid}', '2026-11-03');
    insert into public.diary_section (id, user_id, day_id, section, state) values ('${child}', '${uid}', '${day}', 'pain', 'no_symptoms');`);
  const version = lastLine(await admin.run(`select version from public.diary_day where id = '${day}';`));
  const hold = new Session('lock_order_hold3');
  const d = await userSession('lock_order_d3', uid);
  const i = await userSession('lock_order_i3', uid);

  await hold.run(`begin; select 1 from public.diary_section where id = '${child}' for update;`);
  const deleting = d.start(`select public.delete_row('diary_day', '${day}', ${version}, gen_random_uuid()) ->> 'status';`);
  await blocked('lock_order_d3');
  const reinsert = i.start(`insert into public.diary_day (id, local_date) values ('${day}', '2026-11-04');`);
  // The re-insert waits until the delete ends, then fails on the history of the delete.
  await Promise.race([blocked('lock_order_i3').catch(() => {}), reinsert]);
  await hold.run('commit;');
  const deleted = await deleting;
  const inserted = await reinsert;
  const again = await i.run(`insert into public.diary_day (id, local_date) values ('${day}', '2026-11-04');`);
  hold.close();
  d.close();
  i.close();

  assert.notEqual(sqlstate(deleted), '40P01', `the delete deadlocked: ${deleted}`);
  assert.notEqual(sqlstate(inserted), '40P01', `the re-insert deadlocked: ${inserted}`);
  assert.equal(lastLine(deleted), 'deleted', `the day is deleted: ${deleted}`);
  assert.equal(sqlstate(inserted), '23505', `the re-insert is rejected: ${inserted}`);
  assert.match(again, /SQLSTATE=23505 id belongs to a deleted row/, `after the delete the id stays retired: ${again}`);
});

test('re-inserting the id of a child while its day is being deleted does not deadlock', async () => {
  const uid = await newUser();
  const day = randomUUID();
  const other = randomUUID();
  const [first, second] = [randomUUID(), randomUUID()];
  // "bowel" comes before "pain" both in insertion order and in the (day_id, section) index,
  // so the cascade reaches the first child before the second, whichever plan it uses.
  await admin.run(`insert into public.diary_day (id, user_id, local_date) values
      ('${day}', '${uid}', '2026-11-05'), ('${other}', '${uid}', '2026-11-06');
    insert into public.diary_section (id, user_id, day_id, section, state) values
      ('${first}', '${uid}', '${day}', 'bowel', 'no_symptoms');
    insert into public.diary_section (id, user_id, day_id, section, state) values
      ('${second}', '${uid}', '${day}', 'pain', 'no_symptoms');`);
  const version = lastLine(await admin.run(`select version from public.diary_day where id = '${day}';`));
  const hold = new Session('lock_order_hold4');
  const d = await userSession('lock_order_d4', uid);
  const i = await userSession('lock_order_i4', uid);

  // Only the second child is held, so the delete stops with the first child already
  // deleted (not yet committed). The re-insert then reuses the id of the first child.
  await hold.run(`begin; select 1 from public.diary_section where id = '${second}' for update;`);
  const deleting = d.start(`select public.delete_row('diary_day', '${day}', ${version}, gen_random_uuid()) ->> 'status';`);
  await blocked('lock_order_d4');
  const gone = await admin.run(`select count(*) from (select 1 from public.diary_section where id = '${first}' for key share skip locked) x;`);
  const reinsert = i.start(`insert into public.diary_section (id, day_id, section, state)
    values ('${first}', '${other}', 'pain', 'no_symptoms');`);
  await blocked('lock_order_i4');
  await hold.run('commit;');
  const deleted = await deleting;
  const inserted = await reinsert;
  hold.close();
  d.close();
  i.close();

  assert.equal(lastLine(gone), '0', 'the first child is already being deleted when the re-insert starts');
  assert.notEqual(sqlstate(deleted), '40P01', `the delete deadlocked: ${deleted}`);
  assert.notEqual(sqlstate(inserted), '40P01', `the re-insert deadlocked: ${inserted}`);
  assert.equal(lastLine(deleted), 'deleted', `the day is deleted: ${deleted}`);
  assert.match(inserted, /SQLSTATE=23505 id belongs to a deleted row/, `the id of the child stays retired: ${inserted}`);
});

// Waits until the session is waiting for a lock, or until its statement has finished.
async function blockedOrDone(name, pending) {
  let done = false;
  pending.then(() => (done = true));
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (done) return;
    const out = await admin.run(
      `select count(*) from pg_stat_activity where application_name = '${name}' and wait_event_type = 'Lock';`,
    );
    if (out.trim() === '1') return;
    await sleep(50);
  }
  throw new Error(`${name} neither waited for a lock nor finished`);
}

// Found by the owner's limited check of the fixes: the day of the child is still being
// created when the insert starts, so the trigger finds no day to lock and the insert used
// to take the slot of the section first and lock the day later, at the foreign key check.
// Two extra sessions (C and H) hold a row each to put the steps in that order.
test('inserting a section into a day that is not committed yet does not deadlock', async () => {
  const uid = await newUser();
  const [day, otherDay, yDay] = [randomUUID(), randomUUID(), randomUUID()];
  const [x, y] = [randomUUID(), randomUUID()];
  await admin.run(`insert into public.diary_day (id, user_id, local_date) values
      ('${otherDay}', '${uid}', '2026-11-05'), ('${yDay}', '${uid}', '2026-11-06');
    insert into public.diary_section (id, user_id, day_id, section, state) values
      ('${y}', '${uid}', '${yDay}', 'pain', 'no_symptoms');`);
  const a = await userSession('lock_order_a5', uid);
  const b = await userSession('lock_order_b5', uid);
  const c = await userSession('lock_order_c5', uid);
  const h = new Session('lock_order_h5');

  // C holds the id X in another day; A creates the day, not committed yet.
  await c.run(`begin; insert into public.diary_section (id, day_id, section, state)
    values ('${x}', '${otherDay}', 'general', 'as_usual');`);
  await a.run(`begin; insert into public.diary_day (id, local_date) values ('${day}', '2026-11-07');`);
  // B inserts X into the new day. Before the fix it waited for C's X without the day locked.
  const insert = b.start(`insert into public.diary_section (id, day_id, section, state)
    values ('${x}', '${day}', 'pain', 'no_symptoms');`);
  await blockedOrDone('lock_order_b5', insert);
  await a.run('commit;');
  // H holds Y, so A's move of Y into the slot of B locks both days and then waits for Y.
  await h.run(`begin; select 1 from public.diary_section where id = '${y}' for update;`);
  const move = a.start(`begin; select public.save_change('diary_section', '${y}', 1, gen_random_uuid(), '{"day_id": "${day}"}') ->> 'status';`);
  await blocked('lock_order_a5');
  await c.run('rollback;');
  await blockedOrDone('lock_order_b5', insert);
  await h.run('commit;');
  const moved = await move;
  const committed = await a.run('commit;');
  const inserted = await insert;
  for (const s of [a, b, c, h]) s.close();

  assert.notEqual(sqlstate(inserted), '40P01', `the insert deadlocked: ${inserted}`);
  assert.notEqual(sqlstate(moved), '40P01', `the move deadlocked: ${moved}`);
  assert.equal(lastLine(moved), 'saved', `the move is saved: ${moved}`);
  assert.equal(sqlstate(committed), null, `the move is committed: ${committed}`);
  assert.match(inserted, /SQLSTATE=23503 .*diary_section_day_id_user_id_fkey/, `the insert is refused, the day was not there yet: ${inserted}`);
});
