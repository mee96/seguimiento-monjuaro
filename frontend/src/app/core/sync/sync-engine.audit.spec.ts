import type { SupabaseClient } from '@supabase/supabase-js';
import { memoryOutboxFactory, OutboxStore } from './outbox-store';
import { SupabaseTransport } from './supabase-transport';
import { GateResult, LOCK_RETRY_MS, SyncEngine, SyncEngineDeps } from './sync-engine';
import { SyncTransport } from './sync-transport';
import { EMPTY_SYNC_STATE, SyncError } from './sync-types';
import { FakeServer } from './testing/fake-server';

// Regression tests for the independent audit of the sync engine (findings S-01 to S-15).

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

async function setup(options: Options = {}) {
  const outbox = options.factory ?? memoryOutboxFactory();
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
    ...options.extra,
  });
  const later = async (ms = 600_000) => {
    clock += ms;
    await engine.flush();
  };
  return { engine, server, outbox, gate, timers, later };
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
    await tabB.engine.resolveKeepServer(opId);
    await expect(tabA.engine.resolveKeepMine(opId)).rejects.toThrow(SyncError);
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
    engine.cancelSignOut();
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
        close: () => inner.close(),
        add: async (e) => {
          await write.promise;
          return inner.add(e);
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
});

describe('SupabaseTransport, audit regressions', () => {
  /** A stand-in for the query builder that records what would go in the URL. */
  function client(result: { data: unknown; error: unknown; status: number }) {
    const filters: string[] = [];
    const builder = {
      select: () => builder,
      insert: () => builder,
      eq: (column: string, value: unknown) => (filters.push(`${column}=${String(value)}`), builder),
      is: (column: string) => (filters.push(`${column} is null`), builder),
      limit: () => builder,
      order: () => builder,
      abortSignal: () => Promise.resolve(result),
    };
    const fake = { from: () => builder, rpc: () => builder };
    return { filters, load: async () => fake as unknown as SupabaseClient };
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
});
