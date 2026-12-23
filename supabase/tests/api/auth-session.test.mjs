// End-to-end tests against the local Supabase stack (Auth + Data API), or, only when asked
// for explicitly, against the real project with two synthetic users created beforehand.
// Evidence for checks 2a, 5, 6 and decision P8 over HTTP (2a and 5 on diary_day with a positive control; 6 on all 13 tables and the history) and for decision P2 (option A):
// how the real Auth server sets the TOTP timestamp in the `amr` claim.
// Synthetic users only.
//
// Local run: SUPABASE_URL=... SUPABASE_ANON_KEY=... node --test supabase/tests/api/*.test.mjs
// (CI reads both values from `supabase status -o env`; no key is stored in the repo.)
//
// Real project run: also set SUPABASE_TARGET=real-project and TEST_USER_A_EMAIL,
// TEST_USER_A_PASSWORD, TEST_USER_B_EMAIL and TEST_USER_B_PASSWORD for two users created in
// the dashboard with "Auto confirm" and an @example.test address. Public sign-up is closed
// there, so the users cannot be created over the API. Each run enrols one TOTP factor per user
// and removes it at the end; if a run stops half way, remove the factors in the dashboard.
// The rows the tests write stay until the users are deleted, which also deletes their history.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const URL_BASE = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const REAL = process.env.SUPABASE_TARGET === 'real-project';

if (!URL_BASE || !ANON_KEY) {
  throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY from `supabase status -o env`.');
}
const host = new URL(URL_BASE).hostname;
if (!REAL && host !== '127.0.0.1' && host !== 'localhost') {
  throw new Error(`Refusing to run against ${host}: set SUPABASE_TARGET=real-project to test the real project.`);
}
if (REAL && !host.endsWith('.supabase.co')) {
  throw new Error(`SUPABASE_TARGET=real-project expects a *.supabase.co URL, got ${host}.`);
}
const preCreated = (name) => {
  const email = process.env[`TEST_USER_${name}_EMAIL`];
  const password = process.env[`TEST_USER_${name}_PASSWORD`];
  if (!email || !password) throw new Error(`Set TEST_USER_${name}_EMAIL and TEST_USER_${name}_PASSWORD.`);
  if (!email.endsWith('@example.test')) {
    throw new Error(`TEST_USER_${name}_EMAIL must be a synthetic @example.test address.`);
  }
  return { email, password };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// RFC 6238 TOTP (SHA-1, 6 digits, 30 s), so no extra library is needed.
function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of input.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('invalid base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function totp(secret, at = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString();
  return n.padStart(6, '0');
}

function claims(jwt) {
  return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
}
function totpTimestamp(jwt) {
  const entry = (claims(jwt).amr ?? []).find((m) => m.method === 'totp');
  return entry ? entry.timestamp : null;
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

async function signUpAndSignIn() {
  const email = `synthetic-${randomUUID()}@example.test`;
  const password = `Synthetic-${randomUUID()}`;
  const signup = await call('/auth/v1/signup', { method: 'POST', body: { email, password } });
  assert.equal(signup.status, 200, `local sign-up failed: ${JSON.stringify(signup.json)}`);
  return signIn(email, password);
}

// On the real project the users exist already. A verified factor left by an earlier run
// would stop this run from enrolling a new one, so the run says so instead of failing later.
async function signIn(email, password) {
  const login = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
  assert.equal(login.status, 200, `sign-in failed with status ${login.status}`);
  const left = (login.json.user.factors ?? []).filter((f) => f.status === 'verified');
  assert.equal(left.length, 0, 'the user still has a TOTP factor from an earlier run: remove it in the dashboard');
  return { userId: login.json.user.id, aal1: login.json.access_token, refresh: login.json.refresh_token };
}

async function enrolAndVerify(aal1Token) {
  const enrol = await call('/auth/v1/factors', {
    method: 'POST', token: aal1Token, body: { factor_type: 'totp', friendly_name: `synthetic-${randomUUID()}` },
  });
  assert.equal(enrol.status, 200, `enrol failed: ${JSON.stringify(enrol.json)}`);
  const factorId = enrol.json.id;
  const secret = enrol.json.totp.secret;
  const session = await verify(aal1Token, factorId, secret);
  return { factorId, secret, ...session };
}

async function verify(token, factorId, secret) {
  const challenge = await call(`/auth/v1/factors/${factorId}/challenge`, { method: 'POST', token, body: {} });
  assert.equal(challenge.status, 200, `challenge failed: ${JSON.stringify(challenge.json)}`);
  const res = await call(`/auth/v1/factors/${factorId}/verify`, {
    method: 'POST', token, body: { challenge_id: challenge.json.id, code: totp(secret) },
  });
  assert.equal(res.status, 200, `verify failed: ${JSON.stringify(res.json)}`);
  return { aal2: res.json.access_token, refresh: res.json.refresh_token };
}

const insertDay = (token, id, date) =>
  call('/rest/v1/diary_day', {
    method: 'POST', token, headers: { prefer: 'return=minimal' }, body: { id, local_date: date, mood: 3 },
  });

let a;
let b;
const dayA = randomUUID();
// Each run takes its own block of 6 past dates, picked by the minute it starts, so runs with
// the same users do not hit the rule of one day per date unless they start exactly a
// multiple of 7000 minutes (about 4.9 days) apart.
const runStart = Date.UTC(1900, 0, 1) + (Math.floor(Date.now() / 60_000) % 7000) * 6 * 86_400_000;
const date = (n) => new Date(runStart + n * 86_400_000).toISOString().slice(0, 10);

before(async () => {
  if (REAL) {
    const [ua, ub] = [preCreated('A'), preCreated('B')];
    a = await signIn(ua.email, ua.password);
    b = await signIn(ub.email, ub.password);
  } else {
    a = await signUpAndSignIn();
    b = await signUpAndSignIn();
  }
});

// Removes the factors this run enrolled and ends the sessions.
after(async () => {
  for (const user of [a, b]) {
    if (!user?.factorId || !user.aal2) continue;
    const res = await call(`/auth/v1/factors/${user.factorId}`, { method: 'DELETE', token: user.aal2 });
    if (res.status !== 200) console.log(`could not remove a TOTP factor (status ${res.status}): remove it in the dashboard`);
    await call('/auth/v1/logout', { method: 'POST', token: user.aal2 });
  }
});

test('public sign-up is closed on the real project (check 1)', { skip: !REAL && 'local stack only' }, async () => {
  const signup = await call('/auth/v1/signup', {
    method: 'POST', body: { email: `synthetic-${randomUUID()}@example.test`, password: `Synthetic-${randomUUID()}` },
  });
  // Auth checks this setting before anything else, so no other error (a rate limit, an
  // address it does not accept) can pass for a closed sign-up.
  // Only the status and the error code are printed: an open sign-up would return tokens.
  assert.equal(signup.status, 422, `expected 422, got ${signup.status} (${signup.json?.error_code ?? 'no error code'})`);
  assert.equal(signup.json?.error_code, 'signup_disabled', `expected signup_disabled, got ${signup.json?.error_code}`);
});

test('after TOTP the session is aal2 and the owner can write and read', async () => {
  Object.assign(a, await enrolAndVerify(a.aal1));
  assert.equal(claims(a.aal2).aal, 'aal2');
  assert.ok(totpTimestamp(a.aal2), 'the token carries a totp entry in amr');
  const write = await insertDay(a.aal2, dayA, date(0));
  assert.equal(write.status, 201, JSON.stringify(write.json));
  const read = await call(`/rest/v1/diary_day?select=id&id=eq.${dayA}`, { token: a.aal2 });
  assert.deepEqual(read.json, [{ id: dayA }]);
});

test('a password-only session (aal1) reads nothing and cannot write, although the row exists (check 2a)', async () => {
  // Positive control: the row exists and its owner reads it with aal2.
  const own = await call(`/rest/v1/diary_day?select=id&id=eq.${dayA}`, { token: a.aal2 });
  assert.deepEqual(own.json, [{ id: dayA }]);
  const read = await call(`/rest/v1/diary_day?select=id&id=eq.${dayA}`, { token: a.aal1 });
  assert.equal(read.status, 200);
  assert.deepEqual(read.json, []);
  const write = await insertDay(a.aal1, randomUUID(), date(1));
  assert.ok([401, 403].includes(write.status), `expected 401/403, got ${write.status}`);
});

test('another user with aal2 cannot read or change the first user\'s rows (check 5)', async () => {
  Object.assign(b, await enrolAndVerify(b.aal1));
  const read = await call(`/rest/v1/diary_day?select=id&id=eq.${dayA}`, { token: b.aal2 });
  assert.deepEqual(read.json, []);
  // P8: direct updates and deletes are not allowed for anyone.
  const upd = await call(`/rest/v1/diary_day?id=eq.${dayA}`, {
    method: 'PATCH', token: b.aal2, headers: { prefer: 'return=representation' }, body: { mood: 1 },
  });
  assert.ok([401, 403].includes(upd.status), `direct PATCH: expected 401/403, got ${upd.status}`);
  const del = await call(`/rest/v1/diary_day?id=eq.${dayA}`, {
    method: 'DELETE', token: b.aal2, headers: { prefer: 'return=representation' },
  });
  assert.ok([401, 403].includes(del.status), `direct DELETE: expected 401/403, got ${del.status}`);
  const rpc = await call('/rest/v1/rpc/save_change', {
    method: 'POST', token: b.aal2,
    body: { table_name: 'diary_day', id: dayA, base_version: 1, op_id: randomUUID(), changes: { mood: 1 } },
  });
  assert.equal(rpc.status, 200, JSON.stringify(rpc.json));
  assert.equal(rpc.json.status, 'not_found');
  const stillThere = await call(`/rest/v1/diary_day?select=mood&id=eq.${dayA}`, { token: a.aal2 });
  assert.deepEqual(stillThere.json, [{ mood: 3 }]);
});

test('P8 over HTTP: the owner saves with the base version, a stale version is a conflict', async () => {
  const save = (base, mood) => call('/rest/v1/rpc/save_change', {
    method: 'POST', token: a.aal2,
    body: { table_name: 'diary_day', id: dayA, base_version: base, op_id: randomUUID(), changes: { mood } },
  });
  const first = await save(1, 4);
  assert.equal(first.json.status, 'saved', JSON.stringify(first.json));
  assert.equal(first.json.row.version, 2);
  const stale = await save(1, 2);
  assert.equal(stale.json.status, 'conflict');
  assert.equal(stale.json.row.mood, 4);
  const direct = await call(`/rest/v1/diary_day?id=eq.${dayA}`, { method: 'PATCH', token: a.aal2, body: { mood: 1 } });
  assert.ok([401, 403].includes(direct.status), `owner direct PATCH: expected 401/403, got ${direct.status}`);
});

test('P8 over HTTP: two devices at the same time, only one wins and nothing is overwritten (audit M-03)', async () => {
  const day = randomUUID();
  assert.equal((await insertDay(a.aal2, day, date(2))).status, 201);
  const send = (mood) => call('/rest/v1/rpc/save_change', {
    method: 'POST', token: a.aal2,
    body: { table_name: 'diary_day', id: day, base_version: 1, op_id: randomUUID(), changes: { mood } },
  });
  const results = await Promise.all([send(1), send(5), send(2), send(4)]);
  const statuses = results.map((r) => r.json.status).sort();
  assert.deepEqual(statuses, ['conflict', 'conflict', 'conflict', 'saved'], JSON.stringify(results.map((r) => r.json)));
  const winner = results.find((r) => r.json.status === 'saved');
  const row = await call(`/rest/v1/diary_day?select=mood,version&id=eq.${day}`, { token: a.aal2 });
  assert.deepEqual(row.json, [{ mood: winner.json.row.mood, version: 2 }]);
});

test('P8 over HTTP: the same operation sent twice at the same time is applied once', async () => {
  const day = randomUUID();
  assert.equal((await insertDay(a.aal2, day, date(3))).status, 201);
  const op = randomUUID();
  const send = () => call('/rest/v1/rpc/save_change', {
    method: 'POST', token: a.aal2,
    body: { table_name: 'diary_day', id: day, base_version: 1, op_id: op, changes: { mood: 5 } },
  });
  const results = await Promise.all([send(), send(), send()]);
  const statuses = results.map((r) => r.json?.status ?? r.status).sort();
  assert.deepEqual(statuses, ['applied', 'applied', 'saved'], JSON.stringify(results.map((r) => r.json)));
  const row = await call(`/rest/v1/diary_day?select=version&id=eq.${day}`, { token: a.aal2 });
  assert.deepEqual(row.json, [{ version: 2 }]);
});

test('P8 over HTTP: delete_row with a stale version, the right one, a retry and another user', async () => {
  const day = randomUUID();
  assert.equal((await insertDay(a.aal2, day, date(4))).status, 201);
  const del = (token, base, op = randomUUID()) => call('/rest/v1/rpc/delete_row', {
    method: 'POST', token, body: { table_name: 'diary_day', id: day, base_version: base, op_id: op },
  });
  assert.equal((await del(b.aal2, 1)).json.status, 'gone', 'another user cannot delete it, even with the right version');
  assert.equal((await del(a.aal2, 2)).json.status, 'conflict', 'a stale or wrong version is a conflict');
  const op = randomUUID();
  assert.equal((await del(a.aal2, 1, op)).json.status, 'deleted');
  assert.equal((await del(a.aal2, 1, op)).json.status, 'applied', 'the same delete again is applied, not gone');
  assert.equal((await del(a.aal2, 1)).json.status, 'gone', 'another device deleting it afterwards gets gone');
  const again = await insertDay(a.aal2, day, date(5));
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
});

test('P2 evidence: a token refresh keeps the original TOTP timestamp', async () => {
  const before = totpTimestamp(a.aal2);
  await sleep(2000);
  const res = await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: a.refresh } });
  assert.equal(res.status, 200);
  a.aal2 = res.json.access_token;
  a.refresh = res.json.refresh_token;
  assert.equal(claims(a.aal2).aal, 'aal2', 'a refreshed session stays aal2');
  assert.equal(totpTimestamp(a.aal2), before, 'refresh does not renew the TOTP timestamp');
  console.log(`evidence: totp timestamp before refresh=${before}, after refresh=${totpTimestamp(a.aal2)}`);
});

test('P2 evidence: verifying TOTP again updates the timestamp', async () => {
  const before = totpTimestamp(a.aal2);
  // Wait for the next 30-second TOTP window so the new code is different.
  const msToNextWindow = 30_000 - (Date.now() % 30_000) + 1_000;
  await sleep(msToNextWindow);
  const session = await verify(a.aal2, a.factorId, a.secret);
  a.aal2 = session.aal2;
  const after = totpTimestamp(a.aal2);
  assert.ok(after > before, `expected a newer TOTP timestamp, got ${before} -> ${after}`);
  console.log(`evidence: totp timestamp before re-verify=${before}, after=${after}`);
});
