import { TestBed } from '@angular/core/testing';
import { AccountApi } from '../auth/account-api';
import { createSupabaseClient, SUPABASE_CLIENT } from '../supabase/supabase-client';
import { memoryOutboxFactory } from './outbox-store';
import { SupabaseTransport } from './supabase-transport';
import { SyncEngine } from './sync-engine';
import { SyncTransport } from './sync-transport';

/**
 * Runs only against a local Supabase stack (CI job "Database"), with a synthetic account. Set
 * SYNC_IT_SUPABASE_URL, SYNC_IT_SUPABASE_ANON_KEY and SYNC_IT_SUPABASE_JWT_SECRET to run it. It
 * refuses any other host. Firebase is not called: the token is signed with the local key.
 */
const env =
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const URL_BASE = env['SYNC_IT_SUPABASE_URL'];
const ANON_KEY = env['SYNC_IT_SUPABASE_ANON_KEY'];
const JWT_SECRET = env['SYNC_IT_SUPABASE_JWT_SECRET'];
const LOCAL =
  !!URL_BASE &&
  /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(URL_BASE) &&
  !!ANON_KEY &&
  !!JWT_SECRET;

/** A token with the shape of Firebase's, for an account that does not exist there. */
async function syntheticToken(): Promise<string> {
  const uid = crypto.randomUUID().replaceAll('-', '').slice(0, 28);
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: string) =>
    btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const text = [
    { alg: 'HS256', typ: 'JWT' },
    {
      iss: 'https://securetoken.google.com/seguimiento-monju',
      aud: 'seguimiento-monju',
      sub: uid,
      user_id: uid,
      auth_time: now - 60,
      iat: now,
      exp: now + 3600,
      firebase: { sign_in_provider: 'password' },
    },
  ]
    .map((part) => encode(JSON.stringify(part)))
    .join('.');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return `${text}.${encode(String.fromCharCode(...new Uint8Array(signature)))}`;
}

/** Applies the first save, then loses its answer, like a connection dropped mid-response. */
function losingFirstAnswer(inner: SyncTransport): SyncTransport & { readonly lost: number } {
  let lost = 0;
  return {
    get lost() {
      return lost;
    },
    insert: (t, r) => inner.insert(t, r),
    readById: (t, id) => inner.readById(t, id),
    readByKey: (t, k) => inner.readByKey(t, k),
    readInsertedRow: (t, id) => inner.readInsertedRow(t, id),
    list: (t, f) => inner.list(t, f),
    remove: (t, id, b, op) => inner.remove(t, id, b, op),
    async save(t, id, b, op, c) {
      const result = await inner.save(t, id, b, op, c);
      if (lost === 0) {
        lost += 1;
        return { ok: false, error: { httpStatus: 0, code: null, message: null } };
      }
      return result;
    },
  };
}

async function device(transport: SyncTransport, userId: string) {
  let clock = Date.now();
  const engine = await SyncEngine.open({
    store: await memoryOutboxFactory().factory(userId),
    transport,
    gate: { check: async () => 'ready', refresh: async () => 'ready' },
    now: () => clock,
    random: () => 0.5,
    newId: () => crypto.randomUUID(),
    setTimer: () => () => undefined,
  });
  return {
    engine,
    later: async () => {
      clock += 600_000;
      await engine.flush();
    },
  };
}

describe.skipIf(!LOCAL)('sync engine against local Supabase', () => {
  it(
    'saves, rebases, retries and finds conflicts and duplicates through the real RPCs',
    {
      timeout: 60_000,
    },
    async () => {
      const client = createSupabaseClient({ url: URL_BASE ?? '', anonKey: ANON_KEY ?? '' });
      TestBed.configureTestingModule({
        providers: [{ provide: SUPABASE_CLIENT, useValue: () => client }],
      });
      const token = await syntheticToken();
      const userId = await TestBed.inject(AccountApi).open(token);
      const real = new SupabaseTransport(
        () => client,
        async () => ({ userId, token }),
      );
      const lossy = losingFirstAnswer(real);
      const a = await device(lossy, userId);
      const b = await device(real, userId);
      const dayId = crypto.randomUUID();
      const sectionId = crypto.randomUUID();
      // A date in the past, so the "not in the future" rule holds.
      const date = '2000-01-01';

      // Day, section and a day change queued together: the section bumps the day and the
      // change is rebased on it.
      await a.engine.enqueueInsert('diary_day', { id: dayId, local_date: date, mood: 3 });
      await a.engine.enqueueInsert('diary_section', {
        id: sectionId,
        day_id: dayId,
        section: 'energy',
        state: 'as_usual',
      });
      await a.engine.enqueueSave('diary_day', dayId, 1, { mood: 4 });
      await a.engine.flush();
      // The save was applied and its answer lost: the retry with the same op id says applied.
      expect(lossy.lost).toBe(1);
      await a.later();
      expect(a.engine.state()).toMatchObject({ complete: true, conflicts: 0 });
      expect(await real.readById('diary_day', dayId)).toMatchObject({
        ok: true,
        value: { mood: 4, version: 3 },
      });

      // The list read that the screens use sees the same row, filtered by its column.
      const listed = await real.list('diary_day', { local_date: date });
      expect(listed).toMatchObject({ ok: true, value: [{ id: dayId, version: 3 }] });

      // The history keeps the day as it was inserted (mood 3; the section's bump to version 2
      // is not a change of data), which is how a lost insert answer is told apart from another
      // device's row once the row has moved on.
      expect(await real.readInsertedRow('diary_day', dayId)).toMatchObject({
        ok: true,
        value: { id: dayId, mood: 3 },
      });

      // Device B still had version 1: its change is a conflict and nothing is written.
      await b.engine.enqueueSave('diary_day', dayId, 1, { mood: 1 });
      await b.engine.flush();
      expect(b.engine.conflicts()).toEqual([
        expect.objectContaining({
          type: 'changed',
          server: expect.objectContaining({ mood: 4, version: 3 }),
        }),
      ]);
      await b.engine.resolveKeepServer(b.engine.conflicts()[0].opId, b.engine.conflicts()[0].rev);

      // Device B creates the same day with another id: a duplicate, with the server day found.
      await b.engine.enqueueInsert('diary_day', {
        id: crypto.randomUUID(),
        local_date: date,
        mood: 2,
      });
      await b.engine.flush();
      expect(b.engine.conflicts()).toEqual([
        expect.objectContaining({
          type: 'duplicate',
          server: expect.objectContaining({ id: dayId }),
        }),
      ]);
      await b.engine.resolveKeepServer(b.engine.conflicts()[0].opId, b.engine.conflicts()[0].rev);

      // Delete the section, then the day on top of what A knows: the delete of the day is rebased.
      await a.engine.enqueueDelete('diary_section', sectionId, 1, { dayId });
      await a.engine.enqueueDelete('diary_day', dayId, 3);
      await a.engine.flush();
      expect(a.engine.state()).toMatchObject({ complete: true });
      expect(await real.readById('diary_day', dayId)).toEqual({ ok: true, value: null });

      // Its id cannot be used again: a conflict, never a silent new row.
      await a.engine.enqueueInsert('diary_day', { id: dayId, local_date: date, mood: 3 });
      await a.engine.flush();
      expect(a.engine.conflicts()).toEqual([expect.objectContaining({ type: 'deleted' })]);

      // Deleting the account deletes its rows. The same person starts again with an empty one.
      const api = TestBed.inject(AccountApi);
      await a.engine.enqueueInsert('diary_day', {
        id: crypto.randomUUID(),
        local_date: '2000-01-02',
      });
      await a.engine.flush();
      await api.delete(token);
      expect(await api.open(token)).not.toBe(userId);
      expect(await real.list('diary_day', {})).toEqual({ ok: true, value: [] });
      await api.delete(token);
    },
  );
});
