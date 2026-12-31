// End-to-end tests of the Data API with Firebase accounts. Evidence for checks 5 and 6 and
// decision P8 over HTTP (5 on diary_day with a positive control; 6 on all 13 tables and the
// history). Synthetic users only; their accounts and rows are deleted at the end.
//
// Local run (and CI): SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_JWT_SECRET from
// `supabase status -o env`. Firebase is not called: the tests sign tokens like its own with the
// key of the local stack.
//
// Real project run: SUPABASE_TARGET=real-project, SUPABASE_URL, SUPABASE_ANON_KEY and
// FIREBASE_API_KEY, all public values. It registers two @example.test users in Firebase.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const URL_BASE = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const JWT_SECRET = process.env.SUPABASE_JWT_SECRET;
const FIREBASE_KEY = process.env.FIREBASE_API_KEY;
const REAL = process.env.SUPABASE_TARGET === 'real-project';
const PROJECT = 'seguimiento-monju';

if (!URL_BASE || !ANON_KEY || !(REAL ? FIREBASE_KEY : JWT_SECRET)) {
  throw new Error('Set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_JWT_SECRET (FIREBASE_API_KEY for the real project).');
}
const host = new URL(URL_BASE).hostname;
if (!REAL && host !== '127.0.0.1' && host !== 'localhost') {
  throw new Error(`Refusing to run against ${host}: set SUPABASE_TARGET=real-project to test the real project.`);
}
if (REAL && !host.endsWith('.supabase.co')) {
  throw new Error(`SUPABASE_TARGET=real-project expects a *.supabase.co URL, got ${host}.`);
}

async function call(path, { method = 'GET', token, body, headers = {} } = {}) {
  const res = await fetch(`${URL_BASE}${path}`, {
    method,
    headers: {
      apikey: ANON_KEY,
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function sign(claims, secret = JWT_SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const text = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iat: now, exp: now + 3600, ...claims })}`;
  return `${text}.${createHmac('sha256', secret).update(text).digest('base64url')}`;
}
const firebaseClaims = (uid, extra = {}) => ({
  iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid,
  auth_time: Math.floor(Date.now() / 1000) - 60, firebase: { sign_in_provider: 'password' }, ...extra,
});

async function firebase(action, body) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${FIREBASE_KEY}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  // Only the status is printed: a good answer holds tokens.
  assert.equal(res.status, 200, `Firebase ${action} failed with status ${res.status}`);
  return res.json();
}

async function newAccount() {
  let token;
  let uid = randomUUID().replaceAll('-', '').slice(0, 28);
  if (REAL) {
    const user = await firebase('signUp', {
      email: `synthetic-${randomUUID()}@example.test`, password: `Synthetic-${randomUUID()}`, returnSecureToken: true,
    });
    ({ idToken: token, localId: uid } = user);
  } else {
    token = sign(firebaseClaims(uid));
  }
  const opened = await call('/rest/v1/rpc/open_account', { method: 'POST', token, body: {} });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  return { uid, token, account: opened.json };
}

const insertDay = (token, id, date) =>
  call('/rest/v1/diary_day', {
    method: 'POST', token, headers: { prefer: 'return=minimal' }, body: { id, local_date: date, mood: 3 },
  });

let a;
let b;
const dayA = randomUUID();
const date = (n) => `1900-01-0${n + 1}`;

before(async () => {
  a = await newAccount();
  b = await newAccount();
});

after(async () => {
  for (const user of [a, b]) {
    if (!user) continue;
    await call('/rest/v1/rpc/delete_account', { method: 'POST', token: user.token, body: {} });
    if (REAL) await firebase('delete', { idToken: user.token });
  }
});

test('a password session reads and writes its own rows', async () => {
  const write = await insertDay(a.token, dayA, date(0));
  assert.equal(write.status, 201, JSON.stringify(write.json));
  const read = await call(`/rest/v1/diary_day?select=id,user_id&id=eq.${dayA}`, { token: a.token });
  assert.deepEqual(read.json, [{ id: dayA, user_id: a.account }]);
});

test('another user cannot read or change the first user\'s rows (check 5)', async () => {
  const read = await call(`/rest/v1/diary_day?select=id&id=eq.${dayA}`, { token: b.token });
  assert.deepEqual(read.json, []);
  // P8: direct updates and deletes are not allowed for anyone.
  const upd = await call(`/rest/v1/diary_day?id=eq.${dayA}`, {
    method: 'PATCH', token: b.token, headers: { prefer: 'return=representation' }, body: { mood: 1 },
  });
  assert.ok([401, 403].includes(upd.status), `direct PATCH: expected 401/403, got ${upd.status}`);
  const del = await call(`/rest/v1/diary_day?id=eq.${dayA}`, {
    method: 'DELETE', token: b.token, headers: { prefer: 'return=representation' },
  });
  assert.ok([401, 403].includes(del.status), `direct DELETE: expected 401/403, got ${del.status}`);
  const rpc = await call('/rest/v1/rpc/save_change', {
    method: 'POST', token: b.token,
    body: { table_name: 'diary_day', id: dayA, base_version: 1, op_id: randomUUID(), changes: { mood: 1 } },
  });
  assert.equal(rpc.status, 200, JSON.stringify(rpc.json));
  assert.equal(rpc.json.status, 'not_found');
  const stillThere = await call(`/rest/v1/diary_day?select=mood&id=eq.${dayA}`, { token: a.token });
  assert.deepEqual(stillThere.json, [{ mood: 3 }]);
});

test('P8 over HTTP: the owner saves with the base version, a stale version is a conflict', async () => {
  const save = (base, mood) => call('/rest/v1/rpc/save_change', {
    method: 'POST', token: a.token,
    body: { table_name: 'diary_day', id: dayA, base_version: base, op_id: randomUUID(), changes: { mood } },
  });
  const first = await save(1, 4);
  assert.equal(first.json.status, 'saved', JSON.stringify(first.json));
  assert.equal(first.json.row.version, 2);
  const stale = await save(1, 2);
  assert.equal(stale.json.status, 'conflict');
  assert.equal(stale.json.row.mood, 4);
  const direct = await call(`/rest/v1/diary_day?id=eq.${dayA}`, { method: 'PATCH', token: a.token, body: { mood: 1 } });
  assert.ok([401, 403].includes(direct.status), `owner direct PATCH: expected 401/403, got ${direct.status}`);
});

test('P8 over HTTP: two devices at the same time, only one wins and nothing is overwritten (audit M-03)', async () => {
  const day = randomUUID();
  assert.equal((await insertDay(a.token, day, date(2))).status, 201);
  const send = (mood) => call('/rest/v1/rpc/save_change', {
    method: 'POST', token: a.token,
    body: { table_name: 'diary_day', id: day, base_version: 1, op_id: randomUUID(), changes: { mood } },
  });
  const results = await Promise.all([send(1), send(5), send(2), send(4)]);
  const statuses = results.map((r) => r.json.status).sort();
  assert.deepEqual(statuses, ['conflict', 'conflict', 'conflict', 'saved'], JSON.stringify(results.map((r) => r.json)));
  const winner = results.find((r) => r.json.status === 'saved');
  const row = await call(`/rest/v1/diary_day?select=mood,version&id=eq.${day}`, { token: a.token });
  assert.deepEqual(row.json, [{ mood: winner.json.row.mood, version: 2 }]);
});

test('P8 over HTTP: the same operation sent twice at the same time is applied once', async () => {
  const day = randomUUID();
  assert.equal((await insertDay(a.token, day, date(3))).status, 201);
  const op = randomUUID();
  const send = () => call('/rest/v1/rpc/save_change', {
    method: 'POST', token: a.token,
    body: { table_name: 'diary_day', id: day, base_version: 1, op_id: op, changes: { mood: 5 } },
  });
  const results = await Promise.all([send(), send(), send()]);
  const statuses = results.map((r) => r.json?.status ?? r.status).sort();
  assert.deepEqual(statuses, ['applied', 'applied', 'saved'], JSON.stringify(results.map((r) => r.json)));
  const row = await call(`/rest/v1/diary_day?select=version&id=eq.${day}`, { token: a.token });
  assert.deepEqual(row.json, [{ version: 2 }]);
});

test('P8 over HTTP: delete_row with a stale version, the right one, a retry and another user', async () => {
  const day = randomUUID();
  assert.equal((await insertDay(a.token, day, date(4))).status, 201);
  const del = (token, base, op = randomUUID()) => call('/rest/v1/rpc/delete_row', {
    method: 'POST', token, body: { table_name: 'diary_day', id: day, base_version: base, op_id: op },
  });
  assert.equal((await del(b.token, 1)).json.status, 'gone', 'another user cannot delete it, even with the right version');
  assert.equal((await del(a.token, 2)).json.status, 'conflict', 'a stale or wrong version is a conflict');
  const op = randomUUID();
  assert.equal((await del(a.token, 1, op)).json.status, 'deleted');
  assert.equal((await del(a.token, 1, op)).json.status, 'applied', 'the same delete again is applied, not gone');
  assert.equal((await del(a.token, 1)).json.status, 'gone', 'another device deleting it afterwards gets gone');
  const again = await insertDay(a.token, day, date(5));
  assert.equal(again.status, 409, `re-creating a deleted id: expected 409, got ${again.status}`);
});

test('anonymous requests are denied on data tables and history (check 6)', async () => {
  const tables = [
    'profile', 'programme', 'prescription', 'planned_dose', 'administration', 'device', 'body_reading',
    'measurement_zone', 'measurement_session', 'measurement_value', 'diary_day', 'diary_section',
    'diary_symptom', 'change_log_view',
  ];
  for (const table of tables) {
    const res = await call(`/rest/v1/${table}?select=*`);
    assert.ok([401, 403].includes(res.status), `${table}: expected 401/403, got ${res.status}`);
  }
  for (const name of ['save_change', 'delete_row', 'open_account', 'delete_account']) {
    const res = await call(`/rest/v1/rpc/${name}`, { method: 'POST', body: {} });
    assert.ok([401, 403, 404].includes(res.status), `${name}: expected a refusal, got ${res.status}`);
  }
});

test('the token of another Firebase project, of an anonymous user or of Supabase Auth reads nothing', {
  skip: REAL && 'needs the local signing key',
}, async () => {
  const read = (claims, secret) => call('/rest/v1/diary_day?select=id', { token: sign(claims, secret) });
  const refused = [
    ['another project', firebaseClaims(a.uid, { iss: 'https://securetoken.google.com/other', aud: 'other' })],
    ['another audience', firebaseClaims(a.uid, { aud: 'other' })],
    ['an anonymous user', firebaseClaims(a.uid, { firebase: { sign_in_provider: 'anonymous' } })],
  ];
  for (const [name, claims] of refused) {
    assert.ok([401, 403].includes((await read(claims)).status), name);
  }
  assert.equal((await read(firebaseClaims(a.uid), 'another-key-of-more-than-32-characters')).status, 401, 'a false signature');
  const supabase = await read({ sub: a.account, role: 'authenticated', aal: 'aal2', user_metadata: { firebase_uid: a.uid } });
  assert.deepEqual(supabase.json, [], 'a Supabase Auth session with the id of the account');
  // The positive control of all of them.
  assert.ok((await read(firebaseClaims(a.uid))).json.length > 0);
});

test('the function that recognises the request cannot be called through the API', async () => {
  for (const name of ['prepare', 'own_account', 'firebase_project']) {
    const res = await call(`/rest/v1/rpc/${name}`, { method: 'POST', token: a.token, body: {} });
    assert.equal(res.status, 404, name);
  }
  const schema = await call('/rest/v1/rpc/own_account', {
    method: 'POST', token: a.token, body: {}, headers: { 'content-profile': 'request' },
  });
  assert.equal(schema.status, 406);
});

test('deleting an account deletes its rows and nobody else\'s', async () => {
  const c = await newAccount();
  const day = randomUUID();
  assert.equal((await insertDay(c.token, day, date(0))).status, 201);
  const deleted = await call('/rest/v1/rpc/delete_account', { method: 'POST', token: c.token, body: {} });
  assert.equal(deleted.status, 204, JSON.stringify(deleted.json));
  assert.deepEqual((await call('/rest/v1/diary_day?select=id', { token: c.token })).json, []);
  const other = await call(`/rest/v1/diary_day?select=id&id=eq.${dayA}`, { token: a.token });
  assert.deepEqual(other.json, [{ id: dayA }]);
  if (REAL) await firebase('delete', { idToken: c.token });
});
