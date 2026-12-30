import type { SupabaseClient } from '@supabase/supabase-js';
import { memoryOutboxFactory, OutboxStore } from './outbox-store';
import { SupabaseTransport } from './supabase-transport';
import { GateResult, LOCK_RETRY_MS, SignOutHold, SyncEngine, SyncEngineDeps } from './sync-engine';
import { SyncTransport } from './sync-transport';
import { EMPTY_SYNC_STATE, SyncError } from './sync-types';
import { FakeServer } from './testing/fake-server';

// Regression tests for the independent audit of the sync engine (findings S-01 to S-15).

/** The revision of the conflict as the screen would show it. */
function revOf(engine: SyncEngine, opId: string): number {
  return engine.pendingSummary().find((c) => c.opId === opId)?.rev ?? -1;
}

const USER = '00000000-0000-4000-8000-00000000000a';
const OTHER = '00000000-0000-4000-8000-00000000000b';
const DAY = '11111111-1111-4111-8111-111111111111';
const SECTION = '22222222-2222-4222-8222-222222222222';
const ROW = '33333333-3333-4333-8333-333333333333';
const ZONE = '55555555-5555-4555-8555-555555555555';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

interface Options {
  server?: FakeServer;
  factory?: ReturnType<typeof memoryOutboxFactory>;
  transport?: SyncTransport;
  gate?: () => Promise<GateResult>;
  store?: (store: OutboxStore) => OutboxStore;
  extra?: Partial<SyncEngineDeps>;
  ids?: string;
}

/** The tabs opened on one outbox share one set of Web Locks, as in one browser. */
const holdsByOutbox = new WeakMap<object, ReturnType<typeof holdRegistry>>();

async function setup(options: Options = {}) {
  const outbox = options.factory ?? memoryOutboxFactory();
  const holds = holdsByOutbox.get(outbox) ?? holdRegistry();
  holdsByOutbox.set(outbox, holds);
  const server = options.server ?? new FakeServer();
  let clock = 1_000_000;
  let ids = 0;
  const gate = { queue: [] as GateResult[], fallback: 'ready' as GateResult, refreshes: 0 };
  const timers: number[] = [];
  const store = await outbox.factory(USER);
  const engine = await SyncEngine.open({
    store: options.store ? options.store(store) : store,
    transport: options.transport ?? server,
    gate: {
      check: options.gate ?? (async () => gate.queue.shift() ?? gate.fallback),
      refresh: async () => {
        gate.refreshes += 1;
        return gate.queue.shift() ?? gate.fallback;
      },
    },
    now: () => clock,
    random: () => 0.5,
    newId: () => `${options.ids ?? 'op'}-${++ids}`,
    setTimer: (_fn, ms) => {
      timers.push(ms);
      return () => undefined;
    },
    signOutHold: holds,
    ...options.extra,
  });
  const later = async (ms = 600_000) => {
    clock += ms;
    await engine.flush();
  };
  return { engine, server, outbox, gate, timers, later };
}

/** Web Locks for sign-out, shared by the tabs of one test. dropAll is a reload of every tab. */
function holdRegistry(): SignOutHold & { dropAll(): void } {
  const held = new Set<string>();
  return {
    hold: async (token) => {
      held.add(token);
      return () => held.delete(token);
    },
    held: async (tokens) => tokens.filter((t) => held.has(t)),
    dropAll: () => held.clear(),
  };
}

const day = (mood = 3) => ({ id: DAY, local_date: '2027-01-04', mood });

describe('SyncEngine, audit regressions', () => {
  it('S-01: keeps a delete answered "gone" when the TOTP expired during the call', async () => {
    const { engine, server, gate } = await setup();
    server.seed('diary_day', day());
    server.hidden = true; // RLS hides the row: the old server answered gone.
    gate.queue = ['ready', 'needs-totp'];
    await engine.enqueueDelete('diary_day', DAY, 1);
    await engine.flush();
    expect(server.rows('diary_day').has(DAY)).toBe(true);
    expect(engine.state()).toMatchObject({
      pending: 1,
      complete: false,
      paused: ['needs-totp'],
    });
  });

  it('S-01: keeps the change and pauses when the server refuses the session with 42501', async () => {
    const { engine, server } = await setup();
    server.seed('diary_day', day());
    server.failNext('remove', { httpStatus: 403, code: '42501' });
    await engine.enqueueDelete('diary_day', DAY, 1);
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['needs-totp'] });
  });

  it('S-09: a lost insert answer does not let a pending edit overwrite another device', async () => {
    const { engine, server, later } = await setup();
    server.failNext('insert', { httpStatus: 0 }, true); // applied, answer lost
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 5 });
    server.touch('diary_day', DAY, { mood: 1 }); // another device: v2
    await later();
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 1, version: 2 });
    expect(engine.state()).toMatchObject({ pending: 0, conflicts: 1, complete: false });
  });

  it('S-09: "applied" with a newer row does not rebase the next change', async () => {
    const { engine, server, later } = await setup();
    server.seed('diary_day', day());
    server.failNext('save', { httpStatus: 0 }, true); // v1 -> v2, answer lost
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await engine.flush();
    await engine.enqueueSave('diary_day', DAY, 2, { mood: 5 });
    server.touch('diary_day', DAY, { mood: 1 }); // another device: v3
    await later();
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 1, version: 3 });
    expect(engine.state().conflicts).toBe(1);
  });

  it('S-09: "applied" exactly one ahead still rebases, so her own edits do not conflict', async () => {
    const { engine, server, later } = await setup();
    server.seed('diary_day', day());
    server.failNext('save', { httpStatus: 0 }, true);
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await engine.flush();
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 5 });
    await later();
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 5, version: 3 });
    expect(engine.state().complete).toBe(true);
  });

  it('S-09: a section insert rebases the day only when the day moved by exactly one', async () => {
    const { engine, server } = await setup();
    server.seed('diary_day', day());
    await engine.enqueueInsert('diary_section', { id: SECTION, day_id: DAY, section: 'pain' });
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await engine.flush();
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 4, version: 3 });
    expect(engine.state().complete).toBe(true);
  });

  it('S-09: a section insert does not rebase the day when another device moved it too', async () => {
    const server = new FakeServer();
    server.seed('diary_day', day());
    const transport: SyncTransport = {
      ...server,
      readById: (t, id) => server.readById(t, id),
      list: (t, f) => server.list(t, f),
      readByKey: (t, k) => server.readByKey(t, k),
      readInsertedRow: (t, id) => server.readInsertedRow(t, id),
      save: (t, id, b, op, c) => server.save(t, id, b, op, c),
      remove: (t, id, b, op) => server.remove(t, id, b, op),
      insert: async (t, row) => {
        const result = await server.insert(t, row);
        server.touch('diary_day', DAY, { mood: 1 }); // another device, right after
        return result;
      },
    };
    const { engine } = await setup({ server, transport });
    await engine.enqueueInsert('diary_section', { id: SECTION, day_id: DAY, section: 'pain' });
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await engine.flush();
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 1 });
    expect(engine.state().conflicts).toBe(1);
  });

  it('S-02: an existing row with other values is a conflict, not a confirmation', async () => {
    const { engine, server } = await setup();
    server.seed('diary_day', { ...day(), mood: 1 });
    await engine.enqueueInsert('diary_day', day(4));
    await engine.flush();
    expect(engine.conflicts()).toEqual([
      expect.objectContaining({ rowId: DAY, type: 'changed', server: expect.anything() }),
    ]);
  });

  it('S-02: an insert answered without a row is read back before it is confirmed', async () => {
    const { engine, server } = await setup();
    server.blankInsertAnswer = true;
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.calls.map((c) => c.call)).toEqual(['insert', 'readById']);
    expect(engine.state().complete).toBe(true);
  });

  it('S-04: a late error from another tab does not bring back a confirmed entry', async () => {
    const factory = memoryOutboxFactory();
    const server = new FakeServer();
    const release = deferred<void>();
    const slow: SyncTransport = {
      ...server,
      readById: (t, id) => server.readById(t, id),
      list: (t, f) => server.list(t, f),
      readByKey: (t, k) => server.readByKey(t, k),
      readInsertedRow: (t, id) => server.readInsertedRow(t, id),
      save: (t, id, b, op, c) => server.save(t, id, b, op, c),
      remove: (t, id, b, op) => server.remove(t, id, b, op),
      insert: async () => {
        await release.promise;
        return { ok: false, error: { httpStatus: 0, code: null } };
      },
    };
    const tabA = await setup({ factory, server, transport: slow });
    await tabA.engine.enqueueInsert('diary_day', day()); // tab A starts sending and waits
    const tabB = await setup({ factory, server, ids: 'b' });
    await tabB.engine.flush(); // tab B confirms it
    expect(factory.data.get(USER)?.rows.size).toBe(0);
    release.resolve();
    await tabA.engine.flush();
    expect(factory.data.get(USER)?.rows.size).toBe(0);
    expect(tabA.engine.state().complete).toBe(true);
  });

  it('S-04: a late write cannot undo her choice in another tab', async () => {
    const factory = memoryOutboxFactory();
    const server = new FakeServer();
    server.seed('diary_day', { ...day(), mood: 1, version: 2 });
    const tabA = await setup({ factory, server });
    const opId = await tabA.engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await tabA.engine.flush(); // conflict
    const tabB = await setup({ factory, server, ids: 'b' });
    await tabB.engine.resolveKeepServer(opId, revOf(tabB.engine, opId));
    await expect(tabA.engine.resolveKeepMine(opId, revOf(tabA.engine, opId))).rejects.toThrow(
      SyncError,
    );
    expect(factory.data.get(USER)?.rows.size).toBe(0);
  });

  it('S-12: two tabs share one queue order', async () => {
    const factory = memoryOutboxFactory();
    const tabA = await setup({ factory, extra: { sendLock: async () => false } });
    const tabB = await setup({ factory, ids: 'b', extra: { sendLock: async () => false } });
    await tabA.engine.enqueueSave('diary_day', DAY, 1, { mood: 1 });
    await tabA.engine.enqueueSave('diary_day', DAY, 1, { mood: 2 });
    await tabB.engine.enqueueSave('diary_day', DAY, 1, { mood: 3 });
    const stored = [...(factory.data.get(USER)?.rows.values() ?? [])].sort((a, b) => a.seq - b.seq);
    expect(stored.map((e) => e.opId)).toEqual(['op-1', 'op-2', 'b-1']);
  });

  it('S-04: only the tab holding the lock sends; the other tries again later', async () => {
    const { engine, server, timers } = await setup({ extra: { sendLock: async () => false } });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.calls).toEqual([]);
    expect(timers).toContain(LOCK_RETRY_MS);
  });

  it('S-13: a day is not deleted before an earlier change to its section', async () => {
    const { engine, server } = await setup();
    server.seed('diary_day', day());
    server.failNext('readById', { httpStatus: 0 }); // the section waits for a retry
    await engine.enqueueInsert('diary_section', { id: SECTION, day_id: DAY, section: 'pain' });
    await engine.flush();
    await engine.enqueueDelete('diary_day', DAY, 1);
    await engine.flush();
    expect(server.calls.some((c) => c.call === 'remove')).toBe(false);
    expect(server.rows('diary_day').has(DAY)).toBe(true);
  });

  it('S-14: sign-out stops a send that was still checking the session', async () => {
    const gateAnswer = deferred<GateResult>();
    const { engine, server } = await setup({ gate: () => gateAnswer.promise });
    const add = engine.enqueueInsert('diary_day', day());
    await add;
    const summary = engine.beginSignOut();
    gateAnswer.resolve('ready');
    const items = await summary;
    expect(server.calls).toEqual([]);
    expect(items).toHaveLength(1);
    await expect(engine.enqueueInsert('diary_day', { ...day(), id: ROW })).rejects.toThrow(
      new SyncError('signing-out'),
    );
    await engine.cancelSignOut();
    await engine.flush();
    expect(engine.state().complete).toBe(true);
  });

  it('S-14: is not complete while a change is being stored, nor before the outbox is read', async () => {
    expect(EMPTY_SYNC_STATE.complete).toBe(false);
    const write = deferred<void>();
    const { engine } = await setup({
      store: (inner) => ({
        userId: inner.userId,
        list: () => inner.list(),
        commit: (w) => inner.commit(w),
        addSigningOut: (t) => inner.addSigningOut(t),
        removeSigningOut: (t) => inner.removeSigningOut(t),
        signingOutTokens: () => inner.signingOutTokens(),
        clearForSignOut: (t) => inner.clearForSignOut(t),
        close: () => inner.close(),
        // The entry is in the transaction; the disk is slow to confirm it.
        add: async (e) => {
          const stored = await inner.add(e);
          await write.promise;
          return stored;
        },
      }),
      gate: async () => 'needs-totp',
    });
    expect(engine.state()).toMatchObject({ loaded: true, complete: true });
    const adding = engine.enqueueInsert('diary_day', day());
    expect(engine.state().complete).toBe(false);
    const summary = engine.beginSignOut();
    write.resolve();
    await adding;
    expect(await summary).toHaveLength(1);
  });

  it('S-03: sends nothing once another user is signed in', async () => {
    const { engine, server } = await setup({ extra: { currentUserId: () => OTHER } });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.calls).toEqual([]);
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['needs-sign-in'] });
  });

  it('S-05: retries a 5xx with a server code; fails a 5xx that is bad data', async () => {
    const { engine, server } = await setup();
    server.failNext('insert', { httpStatus: 503, code: '57P02' });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, failed: 0 });
    server.failNext('insert', { httpStatus: 500, code: '23514' });
    await engine.enqueueInsert('body_reading', { id: ROW, weight_kg: 1 });
    // The day is still waiting, so only the reading is sent now.
    await engine.flush();
    expect(engine.state().failed).toBe(1);
  });

  it('S-06: a second 401 pauses without a second refresh', async () => {
    const { engine, server, gate } = await setup();
    server.failNext('insert', { httpStatus: 401 });
    server.failNext('insert', { httpStatus: 401 });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(gate.refreshes).toBe(1);
    expect(engine.state().paused).toEqual(['needs-sign-in']);
  });

  it('S-07: a 401 or 42501 while reading after a 23505 pauses instead of looping', async () => {
    const { engine, server, gate } = await setup();
    server.seed('diary_day', { id: 'other-day', local_date: '2027-01-04' });
    server.failNext('readById', { httpStatus: 403, code: '42501' });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['needs-totp'] });
    expect(server.calls.filter((c) => c.call === 'insert')).toHaveLength(1);
    expect(gate.refreshes).toBe(0);
  });

  it('S-08: network failures do not use up the tries for a missing day', async () => {
    const { engine, server, later } = await setup();
    for (let i = 0; i < 4; i++) {
      server.failNext('readById', { httpStatus: 0 });
    }
    await engine.enqueueInsert('diary_section', { id: SECTION, day_id: DAY, section: 'pain' });
    for (let i = 0; i < 5; i++) {
      await later();
    }
    // Four network failures, then one 23503: still pending.
    expect(engine.state()).toMatchObject({ pending: 1, failed: 0 });
    for (let i = 0; i < 4; i++) {
      await later();
    }
    expect(engine.state().failed).toBe(1);
  });

  it('S-10: finds the other active programme when two devices create one', async () => {
    const { engine, server } = await setup();
    server.seed('programme', { id: 'server-programme', name: 'A', active: true });
    await engine.enqueueInsert('programme', { id: ROW, name: 'B' });
    await engine.flush();
    expect(engine.conflicts()).toEqual([
      expect.objectContaining({
        type: 'duplicate',
        server: expect.objectContaining({ id: 'server-programme' }),
      }),
    ]);
  });

  it('S-11: a zone without side is compared with the database default', async () => {
    const { engine, server } = await setup();
    server.seed('measurement_zone', { id: 'server-zone', name: 'waist', side: 'none' });
    await engine.enqueueInsert('measurement_zone', { id: ZONE, name: 'waist' });
    await engine.flush();
    expect(engine.conflicts()[0]).toMatchObject({
      type: 'duplicate',
      server: expect.objectContaining({ id: 'server-zone' }),
    });
  });

  // ---- Limited check of the fixes (second round) -------------------------------------------

  it('S-04: an old choice is refused when the conflict changed since she saw it', async () => {
    const factory = memoryOutboxFactory();
    const server = new FakeServer();
    server.seed('diary_day', { ...day(), mood: 1, version: 2 });
    const tabA = await setup({ factory, server });
    const opId = await tabA.engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await tabA.engine.flush(); // conflict with v2, shown in tab A
    const seenInA = revOf(tabA.engine, opId);
    server.touch('diary_day', DAY, { mood: 2 }); // another device: v3
    const tabB = await setup({ factory, server, ids: 'b' });
    await tabB.engine.resolveKeepMine(opId, revOf(tabB.engine, opId));
    await tabB.engine.flush(); // new conflict, with v3
    await expect(tabA.engine.resolveKeepMine(opId, seenInA)).rejects.toMatchObject({
      code: 'conflict-changed',
    });
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 2, version: 3 });
  });

  it('S-14: while signing out, nothing can be resolved, retried or added in any tab', async () => {
    const factory = memoryOutboxFactory();
    const server = new FakeServer();
    server.seed('diary_day', { ...day(), mood: 1, version: 2 });
    const tabA = await setup({ factory, server });
    const opId = await tabA.engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await tabA.engine.flush();
    const tabB = await setup({ factory, server, ids: 'b' });
    const summary = await tabA.engine.beginSignOut();
    expect(summary).toHaveLength(1);
    await expect(tabA.engine.resolveKeepServer(opId, revOf(tabA.engine, opId))).rejects.toThrow(
      new SyncError('signing-out'),
    );
    await expect(tabB.engine.resolveKeepServer(opId, revOf(tabB.engine, opId))).rejects.toThrow(
      new SyncError('signing-out'),
    );
    await expect(tabB.engine.retryFailed(opId)).rejects.toThrow(new SyncError('signing-out'));
    await expect(tabB.engine.enqueueInsert('body_reading', { id: ROW })).rejects.toThrow(
      new SyncError('signing-out'),
    );
    expect(await tabA.engine.beginSignOut()).toEqual(summary);
    await tabA.engine.cancelSignOut();
    await tabB.engine.enqueueInsert('body_reading', { id: ROW });
    await tabB.engine.flush();
    expect(server.rows('body_reading').has(ROW)).toBe(true);
  });

  it('S-14: a sign-out left by a tab that reloaded does not block the next one', async () => {
    const factory = memoryOutboxFactory();
    const holds = holdRegistry();
    const old = await setup({ factory, extra: { signOutHold: holds } });
    await old.engine.beginSignOut();
    holds.dropAll(); // the tab reloads: its lock goes, its mark stays on the device
    const fresh = await setup({ factory, ids: 'b', extra: { signOutHold: holds } });
    await fresh.engine.enqueueInsert('diary_day', day());
    await fresh.engine.flush();
    expect(fresh.server.rows('diary_day').has(DAY)).toBe(true);
    expect(factory.data.get(USER)?.signingOut).toEqual([]);
  });

  it('S-14: a finished sign-out does not block the same user when she signs in again', async () => {
    const factory = memoryOutboxFactory();
    const holds = holdRegistry();
    const before = await setup({ factory, extra: { signOutHold: holds } });
    await before.engine.beginSignOut();
    before.engine.close();
    const after = await setup({ factory, ids: 'b', extra: { signOutHold: holds } });
    await after.engine.enqueueInsert('diary_day', day());
    expect(after.engine.state().pending).toBe(1);
  });

  it('S-14: cancelling one of two sign-outs keeps the other in force', async () => {
    const factory = memoryOutboxFactory();
    const holds = holdRegistry();
    const tabA = await setup({ factory, extra: { signOutHold: holds } });
    const tabB = await setup({ factory, ids: 'b', extra: { signOutHold: holds } });
    const tabC = await setup({ factory, ids: 'c', extra: { signOutHold: holds } });
    await tabA.engine.beginSignOut();
    await tabB.engine.beginSignOut();
    await tabA.engine.cancelSignOut();
    await expect(tabC.engine.enqueueInsert('diary_day', day())).rejects.toThrow(
      new SyncError('signing-out'),
    );
    await tabB.engine.cancelSignOut();
    await tabC.engine.enqueueInsert('diary_day', day());
    expect(tabC.engine.state().pending).toBe(1);
  });

  it('S-14: two sign-outs started at once in one tab leave no mark behind after cancel', async () => {
    const factory = memoryOutboxFactory();
    const tab = await setup({ factory });
    const other = await setup({ factory, ids: 'b' });
    await Promise.all([tab.engine.beginSignOut(), tab.engine.beginSignOut()]);
    expect(factory.data.get(USER)?.signingOut).toHaveLength(1);
    await tab.engine.cancelSignOut();
    expect(factory.data.get(USER)?.signingOut).toEqual([]);
    await other.engine.enqueueInsert('diary_day', day());
    expect(other.engine.state().pending).toBe(1);
  });

  it('S-14: a mark that could not be stored fails the sign-out, and a new one stores it', async () => {
    const factory = memoryOutboxFactory();
    let failOnce = true;
    const tab = await setup({
      factory,
      store: (inner) => ({
        userId: inner.userId,
        list: () => inner.list(),
        add: (e) => inner.add(e),
        commit: (w) => inner.commit(w),
        addSigningOut: (t) => {
          if (failOnce) {
            failOnce = false;
            return Promise.reject(new Error('disk full'));
          }
          return inner.addSigningOut(t);
        },
        removeSigningOut: (t) => inner.removeSigningOut(t),
        signingOutTokens: () => inner.signingOutTokens(),
        clearForSignOut: (t) => inner.clearForSignOut(t),
        close: () => inner.close(),
      }),
    });
    const other = await setup({ factory, ids: 'b' });
    await expect(tab.engine.beginSignOut()).rejects.toThrow('disk full');
    expect(tab.engine.state().paused).toEqual([]);
    await tab.engine.beginSignOut();
    await expect(other.engine.enqueueInsert('diary_day', day())).rejects.toThrow(
      new SyncError('signing-out'),
    );
  });

  it('S-14: a tab closed while its sign-out starts leaves no mark or lock behind', async () => {
    const factory = memoryOutboxFactory();
    const holds = holdRegistry();
    const granted = deferred<void>();
    const asked = deferred<void>();
    const tab = await setup({
      factory,
      extra: {
        signOutHold: {
          hold: async (t) => {
            asked.resolve();
            await granted.promise;
            return holds.hold(t);
          },
          held: (t) => holds.held(t),
        },
      },
    });
    const starting = tab.engine.beginSignOut();
    await asked.promise; // the lock is being taken
    tab.engine.close();
    granted.resolve();
    await expect(starting).rejects.toThrow(new SyncError('closed'));
    expect(factory.data.get(USER)?.signingOut).toEqual([]);
    expect(await holds.held(['op-1', 'op-2', 'op-3'])).toEqual([]);
  });

  it('S-14: without Web Locks a sign-out stops only its tab and never blocks the next one', async () => {
    const factory = memoryOutboxFactory();
    factory.data.set(USER, { rows: new Map(), seq: 0, signingOut: ['legacy'] });
    const before = await setup({ factory, extra: { signOutHold: undefined } });
    await before.engine.beginSignOut();
    expect(factory.data.get(USER)?.signingOut).toEqual(['legacy']);
    before.engine.close();
    const after = await setup({ factory, ids: 'b', extra: { signOutHold: undefined } });
    await after.engine.enqueueInsert('diary_day', day());
    expect(after.engine.state().pending).toBe(1);
    expect(factory.data.get(USER)?.signingOut).toEqual([]);
  });

  it('S-14: another tab sends nothing while one is signing out', async () => {
    const factory = memoryOutboxFactory();
    const tabA = await setup({ factory, gate: async () => 'needs-totp' });
    await tabA.engine.enqueueInsert('diary_day', day());
    const tabB = await setup({ factory, ids: 'b' });
    await tabA.engine.beginSignOut();
    await tabB.engine.flush();
    expect(tabB.server.calls).toEqual([]);
    expect(factory.data.get(USER)?.rows.size).toBe(1);
  });

  it('S-03: a request refused as another user pauses for sign-in and keeps the entry', async () => {
    const { engine, server } = await setup();
    server.failNext('insert', { httpStatus: 401, code: 'wrong-user' });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['needs-sign-in'] });
    expect(server.rows('diary_day').size).toBe(0);
  });

  it('S-06: a reopened outbox does not refresh again for the same entry', async () => {
    const factory = memoryOutboxFactory();
    const first = await setup({ factory });
    first.server.failNext('insert', { httpStatus: 401 });
    first.gate.queue = ['ready', 'needs-sign-in'];
    await first.engine.enqueueInsert('diary_day', day());
    await first.engine.flush();
    expect(first.gate.refreshes).toBe(1);
    first.engine.close();
    const second = await setup({ factory });
    second.server.failNext('insert', { httpStatus: 401 });
    await second.engine.flush();
    expect(second.gate.refreshes).toBe(0);
    expect(second.engine.state().paused).toEqual(['needs-sign-in']);
  });

  it('S-06: a manual retry does not allow a second refresh within the window', async () => {
    const { engine, server, gate } = await setup();
    server.failNext('insert', { httpStatus: 401 });
    server.failNext('insert', { httpStatus: 400, code: '22023' }); // after the refresh: permanent
    const opId = await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(gate.refreshes).toBe(1);
    expect(engine.state().failed).toBe(1);
    server.failNext('insert', { httpStatus: 401 });
    await engine.retryFailed(opId);
    await engine.flush();
    expect(gate.refreshes).toBe(1);
    expect(engine.state().paused).toEqual(['needs-sign-in']);
  });

  it('S-08: a manual retry gets a fresh set of tries for a missing day', async () => {
    const { engine, later } = await setup();
    const opId = await engine.enqueueInsert('diary_section', {
      id: SECTION,
      day_id: DAY,
      section: 'pain',
    });
    for (let i = 0; i < 5; i++) {
      await later();
    }
    expect(engine.state().failed).toBe(1);
    await engine.retryFailed(opId);
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, failed: 0 });
  });

  it('S-14: a send whose confirmation the store refuses is not repeated in a loop', async () => {
    const { engine, server, timers } = await setup({
      store: (inner) => ({
        userId: inner.userId,
        list: () => inner.list(),
        add: (e) => inner.add(e),
        commit: async () => false, // another tab began signing out after the check
        addSigningOut: (t) => inner.addSigningOut(t),
        removeSigningOut: (t) => inner.removeSigningOut(t),
        signingOutTokens: () => inner.signingOutTokens(),
        clearForSignOut: (t) => inner.clearForSignOut(t),
        close: () => inner.close(),
      }),
    });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.calls.filter((c) => c.call === 'insert')).toHaveLength(1);
    expect(timers).toContain(LOCK_RETRY_MS);
    expect(engine.state().pending).toBe(1);
  });

  it('S-02: an edited row with this id is confirmed only if the row as inserted holds the insert', async () => {
    const { engine, server } = await setup();
    server.seed('diary_day', { ...day(), mood: 1 }); // inserted by someone else
    server.touch('diary_day', DAY, { mood: 2 });
    await engine.enqueueInsert('diary_day', day(4));
    await engine.flush();
    expect(engine.conflicts()).toEqual([expect.objectContaining({ rowId: DAY, type: 'changed' })]);

    const ok = await setup();
    ok.server.seed('diary_day', day(4)); // this insert, edited afterwards
    ok.server.touch('diary_day', DAY, { mood: 2 });
    await ok.engine.enqueueInsert('diary_day', day(4));
    await ok.engine.flush();
    expect(ok.engine.state().complete).toBe(true);
  });

  it('S-02: a row at a later version whose data never changed is compared as it is', async () => {
    const { engine, server } = await setup();
    server.seed('diary_day', { ...day(), mood: 1, version: 3 }); // bumps only, no history
    await engine.enqueueInsert('diary_day', day(4));
    await engine.flush();
    expect(engine.state().conflicts).toBe(1);
  });

  it('S-02: a failed history read is retried, never taken as a match', async () => {
    const { engine, server } = await setup();
    server.seed('diary_day', day(4));
    server.touch('diary_day', DAY, { mood: 2 });
    server.failNext('readInsertedRow', { httpStatus: 503, code: 'unavailable' });
    await engine.enqueueInsert('diary_day', day(4));
    await engine.flush();
    expect(engine.state()).toMatchObject({ complete: false, conflicts: 0 });
    expect(server.calls.filter((c) => c.call === 'readInsertedRow')).toHaveLength(1);
  });
});

describe('SyncEngine, discarding a refused change and finishing sign-out', () => {
  async function failedDay() {
    const ctx = await setup();
    ctx.server.failNext('insert', { httpStatus: 400, code: '22023' });
    const opId = await ctx.engine.enqueueInsert('diary_day', day());
    await ctx.engine.flush();
    expect(ctx.engine.state().failed).toBe(1);
    return { ...ctx, opId };
  }

  it('discards a failed change she saw, and nothing else', async () => {
    const { engine, opId } = await failedDay();
    await engine.discardFailed(opId, revOf(engine, opId));
    expect(engine.state()).toMatchObject({ failed: 0, pending: 0, complete: true });
  });

  it('refuses when the change moved on since she saw it, or is not failed', async () => {
    const { engine, server, opId } = await failedDay();
    const seen = revOf(engine, opId);
    server.failNext('insert', { httpStatus: 503 }); // stays pending after the retry
    await engine.retryFailed(opId);
    await engine.flush();
    await expect(engine.discardFailed(opId, seen)).rejects.toThrow(
      new SyncError('conflict-changed'),
    );
    await expect(engine.discardFailed(opId, revOf(engine, opId))).rejects.toThrow(
      new SyncError('not-failed'),
    );
  });

  it('refuses while other changes depend on it, so nothing is dropped behind her back', async () => {
    const { engine, opId } = await failedDay();
    await engine.enqueueInsert('diary_section', { id: SECTION, day_id: DAY, section: 'pain' });
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 70 }, { dependsOn: [opId] });
    await expect(engine.discardFailed(opId, revOf(engine, opId))).rejects.toThrow(
      new SyncError('has-dependents'),
    );
    expect(engine.state().failed + engine.state().pending).toBe(3);
  });

  it('refuses to discard while signing out', async () => {
    const { engine, opId } = await failedDay();
    await engine.beginSignOut();
    await expect(engine.discardFailed(opId, revOf(engine, opId))).rejects.toThrow(
      new SyncError('signing-out'),
    );
  });

  it('finishing needs a sign-out begun in this tab', async () => {
    const { engine } = await setup();
    await expect(engine.finishSignOut({ discard: true })).rejects.toThrow(
      new SyncError('not-signing-out'),
    );
  });

  it('with discard, deletes what is left and keeps other tabs out until it closes', async () => {
    const factory = memoryOutboxFactory();
    const tab = await setup({ factory, gate: async () => 'needs-totp' });
    await tab.engine.enqueueInsert('diary_day', day());
    const other = await setup({ factory, ids: 'b' });
    expect(await tab.engine.beginSignOut()).toHaveLength(1);
    await tab.engine.finishSignOut({ discard: true });
    expect(factory.data.get(USER)?.rows.size).toBe(0);
    expect(tab.engine.pendingSummary()).toEqual([]);
    await expect(other.engine.enqueueInsert('body_reading', { id: ROW })).rejects.toThrow(
      new SyncError('signing-out'),
    );
    tab.engine.close();
    await other.engine.enqueueInsert('body_reading', { id: ROW });
    expect(other.engine.state().pending).toBe(1);
  });

  it('with discard, a deletion that was made is not reported as failed when a read fails', async () => {
    const factory = memoryOutboxFactory();
    let failList = false;
    const tab = await setup({
      factory,
      gate: async () => 'needs-totp',
      store: (inner) => ({
        userId: inner.userId,
        list: () => (failList ? Promise.reject(new Error('IndexedDB closed')) : inner.list()),
        commit: (w) => inner.commit(w),
        add: (e) => inner.add(e),
        addSigningOut: (t) => inner.addSigningOut(t),
        removeSigningOut: (t) => inner.removeSigningOut(t),
        signingOutTokens: () => inner.signingOutTokens(),
        clearForSignOut: (t) => inner.clearForSignOut(t),
        close: () => inner.close(),
      }),
    });
    await tab.engine.enqueueInsert('diary_day', day());
    const changed: string[] = [];
    tab.engine.onEntriesChanged((t) => changed.push(t));
    await tab.engine.beginSignOut();
    failList = true;
    await tab.engine.finishSignOut({ discard: true });
    expect(factory.data.get(USER)?.rows.size).toBe(0);
    expect(tab.engine.pendingSummary()).toEqual([]);
    expect(tab.engine.state().pending).toBe(0);
    expect(changed).toContain('diary_day');
  });

  it('without discard, keeps her changes for the next sign-in', async () => {
    const factory = memoryOutboxFactory();
    const tab = await setup({ factory, gate: async () => 'needs-totp' });
    await tab.engine.enqueueInsert('diary_day', day());
    await tab.engine.beginSignOut();
    await tab.engine.finishSignOut({ discard: false });
    tab.engine.close();
    const next = await setup({ factory, ids: 'b', gate: async () => 'needs-totp' });
    expect(next.engine.state().pending).toBe(1);
  });

  it('a discard whose mark is gone deletes nothing', async () => {
    const factory = memoryOutboxFactory();
    const tab = await setup({ factory, gate: async () => 'needs-totp' });
    await tab.engine.enqueueInsert('diary_day', day());
    await tab.engine.beginSignOut();
    factory.data.get(USER)!.signingOut = [];
    await expect(tab.engine.finishSignOut({ discard: true })).rejects.toThrow(
      new SyncError('not-signing-out'),
    );
    expect(factory.data.get(USER)?.rows.size).toBe(1);
  });
});

describe('SupabaseTransport, audit regressions', () => {
  /**
   * A stand-in for supabase-js that records what would go in the URL and the headers. results
   * are returned one per request, the last one repeating.
   */
  function client(
    result:
      | { data: unknown; error: unknown; status: number }
      | { data: unknown; error: unknown; status: number }[],
    session: { userId: string; token: string } | null = { userId: USER, token: 'token-a' },
  ) {
    const results = Array.isArray(result) ? [...result] : [result];
    const filters: string[] = [];
    const headers: string[] = [];
    const ranges: string[] = [];
    const orders: string[] = [];
    const limits: number[] = [];
    let requests = 0;
    const builder = {
      select: () => builder,
      insert: () => builder,
      eq: (column: string, value: unknown) => (filters.push(`${column}=${String(value)}`), builder),
      is: (column: string) => (filters.push(`${column} is null`), builder),
      limit: (n: number) => (limits.push(n), builder),
      order: (column: string, o?: { ascending?: boolean }) => (
        orders.push(`${column} ${o?.ascending === false ? 'desc' : 'asc'}`),
        builder
      ),
      range: (from: number, to: number) => (ranges.push(`${from}-${to}`), builder),
      setHeader: (name: string, value: string) => (headers.push(`${name}: ${value}`), builder),
      abortSignal: () => {
        requests += 1;
        return Promise.resolve(results.length > 1 ? results.shift() : results[0]);
      },
    };
    const fake = {
      from: () => builder,
      rpc: () => builder,
      auth: {
        getSession: async () => ({
          data: {
            session: session ? { user: { id: session.userId }, access_token: session.token } : null,
          },
        }),
      },
    };
    return {
      filters,
      headers,
      ranges,
      orders,
      limits,
      requests: () => requests,
      load: async () => fake as unknown as SupabaseClient,
    };
  }

  it('S-15: sends only id columns as filters and compares the rest on the device', async () => {
    const rows = [
      { id: 'a', day_id: DAY, category: 'digestive', kind: 'nausea' },
      { id: 'b', day_id: DAY, category: 'digestive', kind: 'heartburn' },
    ];
    const { filters, load } = client({ data: rows, error: null, status: 200 });
    const transport = new SupabaseTransport(load);
    const found = await transport.readByKey('diary_symptom', {
      day_id: DAY,
      category: 'digestive',
      kind: 'heartburn',
    });
    expect(filters).toEqual([`day_id=${DAY}`]);
    expect(found).toEqual({ ok: true, value: rows[1] });
  });

  it('S-15: drops the server message, keeping only whether the id was deleted', async () => {
    const { load } = client({
      data: null,
      error: { code: '23505', message: 'id belongs to a deleted row: 78.4' },
      status: 409,
    });
    const result = await new SupabaseTransport(load).insert('diary_day', day());
    expect(result).toEqual({
      ok: false,
      error: { httpStatus: 409, code: '23505', deletedId: true },
    });
    expect(JSON.stringify(result)).not.toContain('78.4');
  });
  it('S-03: sends with the token of the session it checked, and only as the owner', async () => {
    const own = client({ data: [day()], error: null, status: 201 });
    await new SupabaseTransport(own.load).forOwner(USER).insert('diary_day', day());
    expect(own.headers).toEqual(['Authorization: Bearer token-a']);

    const other = client(
      { data: [day()], error: null, status: 201 },
      { userId: OTHER, token: 'b' },
    );
    const result = await new SupabaseTransport(other.load)
      .forOwner(USER)
      .insert('diary_day', day());
    expect(result).toEqual({ ok: false, error: { httpStatus: 401, code: 'wrong-user' } });
    expect(other.requests()).toBe(0);
  });

  it('S-02: asks the server for the oldest history entry only, so no page can leave it out', async () => {
    const inserted = { ...day(4), version: 1 };
    const history = client({
      data: [{ table_name: 'diary_day', old_version: 1, old_row: inserted }],
      error: null,
      status: 200,
    });
    const transport = new SupabaseTransport(history.load);
    expect(await transport.readInsertedRow('diary_day', DAY)).toEqual({
      ok: true,
      value: inserted,
    });
    expect(history.filters).toEqual([`record_id=${DAY}`, 'table_name=diary_day']);
    expect(history.orders).toEqual(['old_version asc', 'changed_at asc']);
    expect(history.limits).toEqual([1]);
  });

  it('S-02: a history answer that is not exactly one well-formed entry is not trusted', async () => {
    const valid = { table_name: 'diary_day', old_version: 1, old_row: day(4) };
    for (const data of [
      [null, valid],
      [valid, valid],
      [{ ...valid, old_version: '1' }],
      [{ ...valid, table_name: 'body_reading' }],
      [{ ...valid, old_row: null }],
      { ...valid },
    ]) {
      const { load } = client({ data, error: null, status: 200 });
      expect(await new SupabaseTransport(load).readInsertedRow('diary_day', DAY)).toEqual({
        ok: false,
        error: { httpStatus: 200, code: 'malformed-response' },
      });
    }
    const empty = client({ data: [], error: null, status: 200 });
    expect(await new SupabaseTransport(empty.load).readInsertedRow('diary_day', DAY)).toEqual({
      ok: true,
      value: null,
    });
  });

  it('S-15: reads every page, so a match past the first thousand rows is found', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `d${i}`, local_date: `x${i}` }));
    const last = { id: 'wanted', local_date: '2027-01-04' };
    const pages = client([
      { data: full, error: null, status: 200 },
      { data: [last], error: null, status: 200 },
    ]);
    const transport = new SupabaseTransport(pages.load);
    expect(await transport.readByKey('diary_day', { local_date: '2027-01-04' })).toEqual({
      ok: true,
      value: last,
    });
    expect(pages.ranges).toEqual(['0-999', '1000-1999']);
  });
});

describe('SyncEngine, keeping the server version when the server moved on', () => {
  const OTHER_DAY = '66666666-6666-4666-8666-666666666666';
  const NEWER_DAY = '77777777-7777-4777-8777-777777777777';

  /** v1 on the server, changed by another device to v2, her change on v1: a conflict with v2. */
  async function changedConflict(options: Options = {}) {
    const server = options.server ?? new FakeServer();
    server.seed('diary_day', { ...day(), mood: 1 });
    server.touch('diary_day', DAY, { mood: 2 });
    const tab = await setup({ ...options, server });
    const opId = await tab.engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await tab.engine.flush();
    expect(tab.engine.conflicts()[0]).toMatchObject({ opId, server: { version: 2 } });
    return { ...tab, opId };
  }

  it('does not drop her change when the server changed again while she chose', async () => {
    const { engine, server, opId } = await changedConflict();
    const seen = revOf(engine, opId);
    server.touch('diary_day', DAY, { mood: 5 }); // another device: v3
    await expect(engine.resolveKeepServer(opId, seen)).rejects.toThrow(
      new SyncError('conflict-changed'),
    );
    expect(engine.pendingSummary()).toHaveLength(1);
    expect(engine.conflicts()[0]).toMatchObject({
      opId,
      type: 'changed',
      local: { mood: 4 },
      server: { mood: 5, version: 3 },
    });
    expect(revOf(engine, opId)).toBeGreaterThan(seen);
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 5, version: 3 });
    // Shown the new version, her choice applies.
    await engine.resolveKeepServer(opId, revOf(engine, opId));
    expect(engine.pendingSummary()).toEqual([]);
  });

  it('keeps her change when the row was deleted on the server while she chose', async () => {
    const { engine, server, opId } = await changedConflict();
    server.rows('diary_day').delete(DAY);
    server.deletedIds.add(DAY);
    await expect(engine.resolveKeepServer(opId, revOf(engine, opId))).rejects.toThrow(
      new SyncError('conflict-changed'),
    );
    expect(engine.conflicts()[0]).toMatchObject({ opId, type: 'deleted', server: null });
  });

  it('keeps her day when the duplicate was deleted and created again on the server', async () => {
    const server = new FakeServer();
    server.seed('diary_day', { id: OTHER_DAY, local_date: '2027-01-04', mood: 1 });
    const { engine } = await setup({ server });
    const opId = await engine.enqueueInsert('diary_day', day(4));
    await engine.flush();
    expect(engine.conflicts()[0]).toMatchObject({ type: 'duplicate', server: { id: OTHER_DAY } });
    const seen = revOf(engine, opId);
    server.rows('diary_day').delete(OTHER_DAY);
    server.seed('diary_day', { id: NEWER_DAY, local_date: '2027-01-04', mood: 2 });
    await expect(engine.resolveKeepServer(opId, seen)).rejects.toThrow(
      new SyncError('conflict-changed'),
    );
    expect(engine.conflicts()[0]).toMatchObject({
      opId,
      type: 'duplicate',
      server: { id: NEWER_DAY, mood: 2 },
    });
    await expect(engine.resolveKeepServer(opId, seen)).rejects.toThrow(
      new SyncError('conflict-changed'),
    );
  });

  it('keeps the conflict as it is when the server cannot be read', async () => {
    const { engine, server, opId } = await changedConflict();
    const seen = revOf(engine, opId);
    server.failNext('readById', { httpStatus: 0 });
    await expect(engine.resolveKeepServer(opId, seen)).rejects.toThrow(
      new SyncError('cannot-check-server'),
    );
    expect(revOf(engine, opId)).toBe(seen);
    expect(engine.conflicts()[0]).toMatchObject({ opId, server: { version: 2 } });
    // Once it can be read, the same choice applies.
    await engine.resolveKeepServer(opId, seen);
    expect(engine.pendingSummary()).toEqual([]);
  });

  it('does not read or drop anything without a recent TOTP', async () => {
    const { engine, server, gate, opId } = await changedConflict();
    const seen = revOf(engine, opId);
    const reads = server.calls.filter((c) => c.call === 'readById').length;
    gate.queue.push('needs-totp');
    await expect(engine.resolveKeepServer(opId, seen)).rejects.toThrow(
      new SyncError('cannot-check-server'),
    );
    expect(server.calls.filter((c) => c.call === 'readById')).toHaveLength(reads);
    expect(revOf(engine, opId)).toBe(seen);
  });

  it('drops nothing when another tab answers the conflict during the read', async () => {
    const factory = memoryOutboxFactory();
    const server = new FakeServer();
    const reading = deferred<void>();
    const release = deferred<void>();
    let slow = false;
    const transport: SyncTransport = {
      insert: (t, r) => server.insert(t, r),
      save: (t, i, b, o, c) => server.save(t, i, b, o, c),
      remove: (t, i, b, o) => server.remove(t, i, b, o),
      readById: async (t, i) => {
        if (slow) {
          reading.resolve();
          await release.promise;
        }
        return server.readById(t, i);
      },
      readInsertedRow: (t, i) => server.readInsertedRow(t, i),
      list: (t, f) => server.list(t, f),
      readByKey: (t, k) => server.readByKey(t, k),
    };
    const tabA = await changedConflict({ factory, server, transport });
    const tabB = await setup({ factory, server, ids: 'b' });
    slow = true;
    const choice = tabA.engine.resolveKeepServer(tabA.opId, revOf(tabA.engine, tabA.opId));
    await reading.promise;
    await tabB.engine.resolveKeepMine(tabA.opId, revOf(tabB.engine, tabA.opId));
    release.resolve();
    await expect(choice).rejects.toBeInstanceOf(SyncError);
    // Her change, kept in tab B, still reaches the server.
    await tabB.engine.flush();
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 4, version: 3 });
  });
});

describe('SyncEngine, own steps for changes stored while another is confirmed', () => {
  /** A store whose next add waits until release() is called. */
  function slowAdds() {
    const state = { slow: false, release: deferred<void>() };
    const wrap = (inner: OutboxStore): OutboxStore => ({
      userId: inner.userId,
      list: () => inner.list(),
      commit: (w) => inner.commit(w),
      add: async (e) => {
        if (state.slow) {
          state.slow = false;
          await state.release.promise;
        }
        return inner.add(e);
      },
      addSigningOut: (t) => inner.addSigningOut(t),
      removeSigningOut: (t) => inner.removeSigningOut(t),
      signingOutTokens: () => inner.signingOutTokens(),
      clearForSignOut: (t) => inner.clearForSignOut(t),
      close: () => inner.close(),
    });
    return { state, wrap };
  }

  it('a second save of the same row, still being stored, follows the first one', async () => {
    const server = new FakeServer();
    server.seed('diary_day', { ...day(), mood: 1 });
    const adds = slowAdds();
    const { engine } = await setup({ server, store: adds.wrap });
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    adds.state.slow = true;
    const second = engine.enqueueSave('diary_day', DAY, 1, { energy: 2 });
    await engine.flush(); // the first is confirmed: v2
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 4, version: 2 });
    adds.state.release.resolve();
    await second;
    await engine.flush();
    expect(engine.conflicts()).toEqual([]);
    expect(engine.pendingSummary()).toEqual([]);
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 4, energy: 2, version: 3 });
  });

  it('a save of the day, still being stored while a section is inserted, follows the section', async () => {
    const server = new FakeServer();
    server.seed('diary_day', { ...day(), mood: 1 });
    const adds = slowAdds();
    const { engine } = await setup({ server, store: adds.wrap });
    await engine.enqueueInsert('diary_section', { id: SECTION, day_id: DAY, section: 'pain' });
    adds.state.slow = true;
    const save = engine.enqueueSave('diary_day', DAY, 1, { mood: 5 });
    await engine.flush(); // the section bumps the day to v2
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ version: 2 });
    adds.state.release.resolve();
    await save;
    await engine.flush();
    expect(engine.conflicts()).toEqual([]);
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 5, version: 3 });
  });

  it('a save stored by another tab after this tab confirmed its own follows that step', async () => {
    const factory = memoryOutboxFactory();
    const server = new FakeServer();
    server.seed('diary_day', { ...day(), mood: 1 });
    const tabA = await setup({ factory, server });
    await tabA.engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await tabA.engine.flush(); // v2, made by this device
    // Tab B, whose form still shows v1, stores a change but does not send (no recent TOTP).
    const tabB = await setup({ factory, server, ids: 'b', gate: async () => 'needs-totp' });
    await tabB.engine.enqueueSave('diary_day', DAY, 1, { energy: 2 });
    await tabA.engine.flush();
    expect(tabA.engine.conflicts()).toEqual([]);
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 4, energy: 2, version: 3 });
  });

  it("never moves a change past another device's version", async () => {
    for (const base of [1, 2]) {
      const server = new FakeServer();
      server.seed('diary_day', { ...day(), mood: 1 });
      const { engine } = await setup({ server });
      await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
      await engine.flush(); // own step 1 → 2
      server.touch('diary_day', DAY, { mood: 3 }); // another device: v3
      await engine.enqueueSave('diary_day', DAY, base, { energy: 2 });
      await engine.flush();
      expect(engine.conflicts()).toMatchObject([{ server: { mood: 3, version: 3 } }]);
      expect(server.rows('diary_day').get(DAY)?.['energy']).toBeUndefined();
    }
  });
});
