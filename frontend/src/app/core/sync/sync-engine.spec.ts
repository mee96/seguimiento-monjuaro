import { memoryOutboxFactory } from './outbox-store';
import { GateResult, SyncEngine } from './sync-engine';
import { ConfirmedChange, OutboxEntry } from './sync-types';
import { FakeServer } from './testing/fake-server';

/** The revision of the conflict as the screen would show it. */
function revOf(engine: SyncEngine, opId: string): number {
  return engine.conflicts().find((c) => c.opId === opId)?.rev ?? -1;
}

const USER = '00000000-0000-4000-8000-00000000000a';
const OTHER = '00000000-0000-4000-8000-00000000000b';
const DAY = '11111111-1111-4111-8111-111111111111';
const SECTION = '22222222-2222-4222-8222-222222222222';
const ROW = '33333333-3333-4333-8333-333333333333';

async function setup(
  options: {
    gate?: GateResult;
    queue?: GateResult[];
    factory?: ReturnType<typeof memoryOutboxFactory>;
  } = {},
) {
  const outbox = options.factory ?? memoryOutboxFactory();
  const server = new FakeServer();
  let clock = 1_000_000;
  let ids = 0;
  const gate = {
    results: options.queue ?? [],
    refreshes: 0,
    fallback: options.gate ?? ('ready' as GateResult),
  };
  const timers: number[] = [];
  const confirmed: ConfirmedChange[] = [];
  const engine = await SyncEngine.open({
    store: await outbox.factory(USER),
    transport: server,
    gate: {
      check: async () => gate.results.shift() ?? gate.fallback,
      refresh: async () => {
        gate.refreshes += 1;
        return gate.results.shift() ?? gate.fallback;
      },
    },
    now: () => clock,
    random: () => 0.5,
    newId: () => `op-${++ids}`,
    setTimer: (_fn, ms) => {
      timers.push(ms);
      return () => undefined;
    },
  });
  engine.onConfirmed((c) => confirmed.push(c));
  const later = async (ms = 600_000) => {
    clock += ms;
    await engine.flush();
  };
  /** The session becomes ready, as after a new TOTP. */
  const ready = async () => {
    gate.fallback = 'ready';
    engine.sessionChanged();
    await engine.flush();
  };
  return { engine, server, outbox, gate, timers, confirmed, later, ready };
}

const day = (id = DAY, local_date = '2027-01-04') => ({ id, local_date, mood: 3 });

describe('SyncEngine', () => {
  it('stores an insert, sends it and removes it once the server confirms', async () => {
    const { engine, server, confirmed } = await setup();
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.rows('diary_day').get(DAY)?.['version']).toBe(1);
    expect(engine.state()).toMatchObject({ pending: 0, complete: true });
    expect(confirmed).toEqual([
      {
        table: 'diary_day',
        rowId: DAY,
        row: expect.objectContaining({ id: DAY }),
        ownStep: null,
        parent: null,
      },
    ]);
  });

  it('says which version step was its own, so an open form can follow it', async () => {
    const { engine, server, confirmed } = await setup();
    server.seed('diary_day', day());
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    // A form opened on version 1 while that change is still queued.
    let formBase = 1;
    engine.onConfirmed((c) => {
      if (c.rowId === DAY && c.ownStep?.from === formBase) {
        formBase = c.ownStep.to;
      }
    });
    await engine.flush();
    expect(confirmed.at(-1)).toMatchObject({ ownStep: { from: 1, to: 2 }, parent: null });
    await engine.enqueueSave('diary_day', DAY, formBase, { mood: 5 });
    await engine.flush();
    expect(engine.conflicts()).toEqual([]);
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 5, version: 3 });
  });

  it('gives no step when the version is not proven to be its own', async () => {
    const { engine, server, confirmed, later } = await setup();
    server.seed('diary_day', { ...day(), version: 2 });
    // Applied, answer lost, then another device edits: the retry says applied at version 4.
    server.failNext('save', { httpStatus: 0 }, true);
    await engine.enqueueSave('diary_day', DAY, 2, { mood: 4 });
    await engine.flush();
    server.touch('diary_day', DAY, { mood: 1 });
    await later();
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({
      row: expect.objectContaining({ version: 4 }),
      ownStep: null,
    });
    await engine.enqueueDelete('diary_day', DAY, 4);
    await engine.flush();
    expect(confirmed.at(-1)).toMatchObject({ row: null, ownStep: null });
  });

  it("gives the day's step for a section change proven to have made it", async () => {
    const { engine, server, confirmed } = await setup();
    server.seed('diary_day', day());
    server.seed('diary_section', { id: SECTION, day_id: DAY, section: 'pain' });
    await engine.enqueueSave('diary_section', SECTION, 1, { state: 'as_usual' }, { dayId: DAY });
    await engine.flush();
    expect(confirmed.at(-1)).toMatchObject({
      ownStep: { from: 1, to: 2 },
      parent: { id: DAY, ownStep: { from: 1, to: 2 } },
    });
  });

  it('keeps the entry on the device until the server answers', async () => {
    const { engine, outbox, server } = await setup({ gate: 'needs-sign-in' });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.calls).toEqual([]);
    expect(outbox.data.get(USER)?.rows.size).toBe(1);
    expect(engine.state()).toMatchObject({
      pending: 1,
      complete: false,
      paused: ['needs-sign-in'],
    });
  });

  it('turns a stale save into a conflict with both versions and writes nothing', async () => {
    const { engine, server } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    server.touch('body_reading', ROW, { weight_kg: 71 });
    const opId = await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.flush();
    expect(server.rows('body_reading').get(ROW)).toMatchObject({ weight_kg: 71, version: 2 });
    expect(engine.conflicts()).toEqual([
      {
        opId,
        table: 'body_reading',
        kind: 'save',
        rowId: ROW,
        type: 'changed',
        rev: expect.any(Number),
        local: { weight_kg: 69 },
        server: expect.objectContaining({ weight_kg: 71, version: 2 }),
      },
    ]);
    expect(engine.state()).toMatchObject({ conflicts: 1, complete: false });
  });

  it('keep mine sends the change again on top of the server version', async () => {
    const { engine, server } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    server.touch('body_reading', ROW, { weight_kg: 71 });
    const opId = await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.flush();
    await engine.resolveKeepMine(opId, revOf(engine, opId));
    await engine.flush();
    expect(server.rows('body_reading').get(ROW)).toMatchObject({ weight_kg: 69, version: 3 });
    expect(engine.state().complete).toBe(true);
  });

  it('keep server drops only that change, on her choice', async () => {
    const { engine, server } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    server.touch('body_reading', ROW, { weight_kg: 71 });
    const opId = await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.flush();
    await engine.resolveKeepServer(opId, revOf(engine, opId));
    expect(server.rows('body_reading').get(ROW)).toMatchObject({ weight_kg: 71 });
    expect(engine.state().complete).toBe(true);
  });

  it('after a lost answer, sends the same opId again and the server says applied', async () => {
    const { engine, server, later } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    server.failNext('save', { httpStatus: 0 }, true);
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.flush();
    expect(engine.state().pending).toBe(1);
    await later();
    const saves = server.calls.filter((c) => c.call === 'save');
    expect(saves.map((c) => c.opId)).toEqual(['op-1', 'op-1']);
    expect(server.rows('body_reading').get(ROW)).toMatchObject({ weight_kg: 69, version: 2 });
    expect(engine.state().complete).toBe(true);
  });

  it('after a lost answer to an insert, finds the row and confirms it, with one row', async () => {
    const { engine, server, later } = await setup();
    server.failNext('insert', { httpStatus: 0 }, true);
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    await later();
    expect(server.rows('diary_day').size).toBe(1);
    expect(engine.state().complete).toBe(true);
  });

  it('retries a deadlock with the same opId and a growing wait', async () => {
    const { engine, server, timers, later } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    server.failNext('save', { httpStatus: 409, code: '40P01' });
    server.failNext('save', { httpStatus: 409, code: '40P01' });
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.flush();
    await later(1000);
    await later(2000);
    expect(server.calls.filter((c) => c.call === 'save').map((c) => c.opId)).toEqual([
      'op-1',
      'op-1',
      'op-1',
    ]);
    expect(timers).toContain(1000);
    expect(timers).toContain(2000);
    expect(Math.max(...timers)).toBe(2000);
    expect(engine.state().complete).toBe(true);
  });

  it('marks an insert of a deleted id as a conflict, never drops it', async () => {
    const { engine, server } = await setup();
    server.deletedIds.add(DAY);
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(engine.conflicts()[0]).toMatchObject({ type: 'deleted', server: null });
  });

  it('marks a save of a row that is gone, with a valid session, as deleted on the server', async () => {
    const { engine } = await setup();
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.flush();
    expect(engine.conflicts()[0]).toMatchObject({ type: 'deleted' });
  });

  it('does not take not_found for a delete when the TOTP is old: it pauses', async () => {
    const { engine } = await setup({ queue: ['ready', 'needs-totp'] });
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.flush();
    expect(engine.conflicts()).toEqual([]);
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['needs-totp'] });
  });

  it('sends nothing with an expired TOTP', async () => {
    const { engine, server } = await setup({ gate: 'needs-totp' });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.calls).toEqual([]);
    expect(engine.state().paused).toEqual(['needs-totp']);
  });

  it('pauses on 42501 and keeps the entry', async () => {
    const { engine, server } = await setup();
    server.failNext('insert', { httpStatus: 403, code: '42501' });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['needs-totp'] });
  });

  it('refreshes the session once after a 401, then pauses for sign-in', async () => {
    const { engine, server, gate } = await setup();
    server.failNext('insert', { httpStatus: 401, code: 'PGRST303' });
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(gate.refreshes).toBe(1);
    expect(engine.state().complete).toBe(true);

    server.failNext('insert', { httpStatus: 401, code: 'PGRST303' });
    server.failNext('insert', { httpStatus: 401, code: 'PGRST303' });
    await engine.enqueueInsert(
      'diary_day',
      day('44444444-4444-4444-8444-444444444444', '2027-01-05'),
    );
    await engine.flush();
    // One refresh per operation (S-06): the second 401 pauses without refreshing again.
    expect(gate.refreshes).toBe(2);
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['needs-sign-in'] });
  });

  it('keeps a validation error as failed, with its code only, and can send it again', async () => {
    const { engine, server } = await setup();
    server.failNext('insert', {
      httpStatus: 400,
      code: '23514',
    });
    const opId = await engine.enqueueInsert('body_reading', { id: ROW, weight_kg: 999 });
    await engine.flush();
    expect(engine.state().failed).toBe(1);
    expect(JSON.stringify(engine.pendingSummary())).not.toContain('999');
    await engine.retryFailed(opId);
    await engine.flush();
    expect(engine.state().complete).toBe(true);
  });

  it('sends a section only after its day, even when the day has to wait', async () => {
    const { engine, server, later } = await setup();
    server.failNext('insert', { httpStatus: 0 });
    await engine.enqueueInsert('diary_day', day());
    await engine.enqueueInsert('diary_section', {
      id: SECTION,
      day_id: DAY,
      section: 'energy',
      status: 'as_usual',
    });
    await engine.flush();
    expect(server.calls.filter((c) => c.call === 'insert').map((c) => c.table)).toEqual([
      'diary_day',
    ]);
    await later();
    expect(server.rows('diary_section').has(SECTION)).toBe(true);
    expect(engine.state().complete).toBe(true);
  });

  it('gives up on a section whose day is not on the server after 5 tries', async () => {
    const { engine, later } = await setup();
    await engine.enqueueInsert('diary_section', {
      id: SECTION,
      day_id: DAY,
      section: 'energy',
      status: 'as_usual',
    });
    await engine.flush();
    for (let i = 0; i < 5; i++) {
      await later();
    }
    expect(engine.state()).toMatchObject({ failed: 1, pending: 0 });
    expect(engine.pendingSummary()[0]).toMatchObject({ state: 'failed' });
  });

  it('rebases a second edit made on this device, so it does not conflict with the first', async () => {
    const { engine, server, ready } = await setup({ gate: 'needs-sign-in' });
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 68 });
    await engine.flush();
    expect(engine.state().pending).toBe(2);
    await ready();
    expect(server.rows('body_reading').get(ROW)).toMatchObject({ weight_kg: 68, version: 3 });
    expect(engine.state().complete).toBe(true);
  });

  it('rebases a day save queued after a section, which bumps the day', async () => {
    const { engine, server, ready } = await setup({ gate: 'needs-sign-in' });
    server.seed('diary_day', day());
    await engine.enqueueInsert('diary_section', {
      id: SECTION,
      day_id: DAY,
      section: 'energy',
      status: 'as_usual',
    });
    await engine.enqueueSave('diary_day', DAY, 1, { mood: 4 });
    await ready();
    expect(server.rows('diary_day').get(DAY)).toMatchObject({ mood: 4, version: 3 });
    expect(engine.conflicts()).toEqual([]);
  });

  it('does not rebase over a change from another device', async () => {
    const { engine, server, ready } = await setup({ gate: 'needs-sign-in' });
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await engine.enqueueSave('body_reading', ROW, 1, { weight_kg: 68 });
    await engine.flush();
    server.touch('body_reading', ROW, { weight_kg: 75 });
    await ready();
    expect(engine.state()).toMatchObject({ conflicts: 1, pending: 1 });
    expect(server.rows('body_reading').get(ROW)).toMatchObject({ weight_kg: 75 });
  });

  it('a day created on two devices is a duplicate; keeping the server day moves its sections there', async () => {
    const { engine, server } = await setup();
    const serverDay = '55555555-5555-4555-8555-555555555555';
    server.seed('diary_day', day(serverDay));
    const dayOp = await engine.enqueueInsert('diary_day', day());
    await engine.enqueueInsert('diary_section', {
      id: SECTION,
      day_id: DAY,
      section: 'energy',
      status: 'as_usual',
    });
    await engine.flush();
    expect(engine.conflicts()).toEqual([
      expect.objectContaining({
        opId: dayOp,
        type: 'duplicate',
        server: expect.objectContaining({ id: serverDay }),
      }),
    ]);
    expect(server.calls.some((c) => c.table === 'diary_section')).toBe(false);
    await engine.resolveKeepServer(dayOp, revOf(engine, dayOp));
    await engine.flush();
    expect(server.rows('diary_section').get(SECTION)).toMatchObject({ day_id: serverDay });
    expect(engine.state().complete).toBe(true);
  });

  it('keep mine is refused for a deleted or duplicate row', async () => {
    const { engine, server } = await setup();
    server.deletedIds.add(DAY);
    const opId = await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    await expect(engine.resolveKeepMine(opId, revOf(engine, opId))).rejects.toMatchObject({
      code: 'cannot-keep-mine',
    });
  });

  it('does not send while locked or signing out, and nothing is deleted', async () => {
    const { engine, server } = await setup();
    engine.pause('locked');
    await engine.enqueueInsert('diary_day', day());
    await engine.flush();
    expect(server.calls).toEqual([]);
    expect(engine.state()).toMatchObject({ pending: 1, paused: ['locked'] });
    engine.resume('locked');
    await engine.flush();
    expect(engine.state().complete).toBe(true);
  });

  it('keeps entries across a reload and sends them on the next start', async () => {
    const outbox = memoryOutboxFactory();
    const first = await setup({ factory: outbox, gate: 'needs-sign-in' });
    await first.engine.enqueueInsert('diary_day', day());
    await first.engine.flush();
    first.engine.close();
    const second = await setup({ factory: outbox });
    expect(second.engine.state().pending).toBe(1);
    await second.engine.flush();
    expect(second.server.rows('diary_day').has(DAY)).toBe(true);
    expect(second.engine.state().complete).toBe(true);
  });

  it("never opens or sends another user's entries", async () => {
    const outbox = memoryOutboxFactory();
    await outbox.factory(OTHER);
    const foreign: OutboxEntry = {
      opId: 'foreign',
      seq: 1,
      rev: 1,
      userId: OTHER,
      kind: 'insert',
      table: 'diary_day',
      rowId: DAY,
      baseVersion: null,
      payload: day(),
      dayId: null,
      parents: [],
      dependsOn: [],
      createdAt: 1,
      attempts: 0,
      missingDayAttempts: 0,
      refreshedAt: null,
      nextAttemptAt: 0,
      state: 'pending',
      lastError: null,
      conflict: null,
    };
    outbox.data.get(OTHER)?.rows.set(foreign.opId, foreign);
    // Also one with the wrong user inside this user's store, which must be ignored.
    await outbox.factory(USER);
    outbox.data.get(USER)?.rows.set('misplaced', { ...foreign, opId: 'misplaced' });
    const { engine, server } = await setup({ factory: outbox });
    await engine.flush();
    expect(outbox.opened.filter((u) => u === OTHER)).toHaveLength(1);
    expect(server.calls).toEqual([]);
    expect(engine.state().complete).toBe(true);
  });

  it('requires a version and a day where the server needs them', async () => {
    const { engine } = await setup();
    await expect(engine.enqueueSave('body_reading', ROW, 0, { weight_kg: 1 })).rejects.toThrow(
      TypeError,
    );
    await expect(
      engine.enqueueSave('diary_section', SECTION, 1, { status: 'as_usual' }),
    ).rejects.toThrow(TypeError);
    await expect(engine.enqueueInsert('diary_section', { id: SECTION })).rejects.toThrow(TypeError);
  });
});
