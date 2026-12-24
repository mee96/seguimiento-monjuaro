import { memoryOutboxFactory } from './outbox-store';
import { SyncEngine } from './sync-engine';
import { FakeServer } from './testing/fake-server';

// An entry waits for the rows it points to, a delete waits for the rows pointing to it, and
// dependsOn orders entries the foreign keys do not link (replacing a prescription).

const USER = '00000000-0000-4000-8000-00000000000a';
const OLD = '10000000-0000-4000-8000-000000000001';
const NEW = '10000000-0000-4000-8000-000000000002';
const DOSE = '20000000-0000-4000-8000-000000000001';
const DEVICE = '30000000-0000-4000-8000-000000000001';
const READING = '40000000-0000-4000-8000-000000000001';
const ZONE = '50000000-0000-4000-8000-000000000001';
const SESSION = '60000000-0000-4000-8000-000000000001';
const VALUE = '70000000-0000-4000-8000-000000000001';

async function setup() {
  const outbox = memoryOutboxFactory();
  const server = new FakeServer();
  let clock = 1_000_000;
  let ids = 0;
  const engine = await SyncEngine.open({
    store: await outbox.factory(USER),
    transport: server,
    gate: { check: async () => 'ready', refresh: async () => 'ready' },
    now: () => clock,
    random: () => 0.5,
    newId: () => `op-${++ids}`,
    setTimer: () => () => undefined,
  });
  const later = async () => {
    clock += 600_000;
    await engine.flush();
  };
  const sent = (table: string) => server.calls.filter((c) => c.table === table).length;
  return { engine, server, later, sent };
}

const prescription = (id = OLD) => ({ id, dose_mg: 2.5, starts_on: '2027-01-01' });
const dose = { id: DOSE, prescription_id: OLD, planned_on: '2027-01-08' };

describe('SyncEngine, references between tables', () => {
  it('a planned date waits while its prescription is retried, then goes', async () => {
    const { engine, server, later, sent } = await setup();
    server.failNext('insert', { httpStatus: 503 });
    await engine.enqueueInsert('prescription', prescription());
    await engine.enqueueInsert('planned_dose', dose);
    await engine.flush();
    expect(sent('planned_dose')).toBe(0);
    expect(engine.state()).toMatchObject({ pending: 2, failed: 0 });
    await later();
    expect(server.rows('planned_dose').has(DOSE)).toBe(true);
    expect(engine.state().complete).toBe(true);
  });

  it('a planned date stays pending, not failed, while its prescription has failed', async () => {
    const { engine, server, sent } = await setup();
    server.failNext('insert', { httpStatus: 400, code: '23514' });
    await engine.enqueueInsert('prescription', prescription());
    await engine.enqueueInsert('planned_dose', dose);
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, failed: 1 });
    expect(sent('planned_dose')).toBe(0);
  });

  it('replacing a prescription: the new one waits for the old one to be closed', async () => {
    const { engine, server, later, sent } = await setup();
    server.seed('prescription', prescription());
    server.failNext('save', { httpStatus: 0 });
    const close = await engine.enqueueSave('prescription', OLD, 1, { ends_on: '2027-01-31' });
    await engine.enqueueInsert(
      'prescription',
      { ...prescription(NEW), starts_on: '2027-02-01' },
      { dependsOn: [close] },
    );
    await engine.flush();
    expect(server.calls.filter((c) => c.call === 'insert')).toHaveLength(0);
    await later();
    expect(server.rows('prescription').get(OLD)).toMatchObject({ ends_on: '2027-01-31' });
    expect(server.rows('prescription').has(NEW)).toBe(true);
    expect(sent('prescription')).toBe(3);
  });

  it('a prescription is not deleted before an earlier planned date that points to it', async () => {
    const { engine, server, sent } = await setup();
    server.seed('prescription', prescription());
    server.failNext('insert', { httpStatus: 0 });
    await engine.enqueueInsert('planned_dose', dose);
    await engine.flush();
    await engine.enqueueDelete('prescription', OLD, 1);
    await engine.flush();
    expect(server.calls.some((c) => c.call === 'remove')).toBe(false);
    expect(sent('prescription')).toBe(0);
  });

  it('a reading whose device is not on the server is tried a few times, then failed', async () => {
    const { engine, later } = await setup();
    await engine.enqueueInsert('body_reading', { id: READING, device_id: DEVICE, weight_kg: 70 });
    await engine.flush();
    expect(engine.state()).toMatchObject({ pending: 1, failed: 0 });
    for (let i = 0; i < 4; i++) {
      await later();
    }
    expect(engine.state().failed).toBe(1);
  });

  it('a value moves with its zone when she keeps the server copy of a duplicated zone', async () => {
    const { engine, server } = await setup();
    server.seed('measurement_zone', { id: 'server-zone', name: 'waist', side: 'none' });
    server.seed('measurement_session', { id: SESSION, measured_on: '2027-01-04' });
    await engine.enqueueInsert('measurement_zone', { id: ZONE, name: 'waist' });
    await engine.enqueueInsert('measurement_value', {
      id: VALUE,
      zone_id: ZONE,
      session_id: SESSION,
      measured_on: '2027-01-04',
      value_cm: 80,
    });
    await engine.flush();
    const [conflict] = engine.conflicts();
    expect(conflict).toMatchObject({ type: 'duplicate' });
    await engine.resolveKeepServer(conflict.opId, conflict.rev);
    await engine.flush();
    expect(server.rows('measurement_value').get(VALUE)).toMatchObject({ zone_id: 'server-zone' });
    expect(engine.state().complete).toBe(true);
  });
});
