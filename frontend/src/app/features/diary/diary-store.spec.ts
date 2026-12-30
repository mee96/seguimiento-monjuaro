import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { SessionService, SessionState } from '../../core/auth/session.service';
import { memoryOutboxFactory, OutboxStoreFactory } from '../../core/sync/outbox-store';
import { OUTBOX_STORE_FACTORY, SyncService, SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { treatmentProviders, settle } from '../treatment/treatment-testing';
import { DiaryStore } from './diary-store';
import { dayInfo, Entry, sections } from './diary';
import { compare } from '../conflicts/comparison';
const [energy, general, pain, bowel, digestive, appetite, notes] = sections;
const date = '2027-03-28';
const day = { id: 'day', local_date: date };
function setup(factory?: OutboxStoreFactory) {
  TestBed.configureTestingModule({ providers: treatmentProviders() });
  if (factory) TestBed.overrideProvider(OUTBOX_STORE_FACTORY, { useValue: factory });
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  const store = TestBed.inject(DiaryStore);
  const sync = TestBed.inject(SyncService);
  const refresh = async () => {
    await sync.flush();
    await store.reload();
  };
  return { store, sync, server, refresh };
}
function latch() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { release, wait };
}
it.each([date, '2027-10-31'])(
  'round trips every field, section and symptom on %s',
  async (local_date) => {
    const { store, server, sync, refresh } = setup();
    await store.reload();
    await sync.pause('locked');
    const entries: Entry[] = [
      { energy: 3, sleepH: 7.5, sleepQuality: 2 },
      { mood: 5, overall: 1 },
      {},
      {},
      {},
      { appetite: 4, appetiteChange: 'less' },
      { notes: 'Texto inventado' },
    ];
    for (const [i, s] of sections.entries()) {
      if (s.symptoms)
        entries[i].symptoms = Object.fromEntries(
          s.symptoms.map((k) => [
            k,
            k === 'other' ? { intensity: 3, text: 'Ejemplo' } : { intensity: 1 },
          ]),
        );
      await store.open(local_date, s)(entries[i]);
    }
    expect(await sync.localEntries('diary_day')).toHaveLength(4);
    expect((await sync.localEntries('diary_day')).filter((e) => e.kind === 'insert')).toHaveLength(
      1,
    );
    await sync.resume('locked');
    await refresh();
    expect(sync.state().complete).toBe(true);
    expect([...server.rows('diary_day').values()]).toMatchObject([
      {
        local_date,
        energy: 3,
        sleep_h: 7.5,
        sleep_quality: 2,
        mood: 5,
        overall: 1,
        appetite: 4,
        appetite_change: 'less',
        notes: 'Texto inventado',
      },
    ]);
    expect(server.rows('diary_section').size).toBe(7);
    expect(server.rows('diary_symptom').size).toBe(13);
    for (const [i, s] of sections.entries())
      expect(store.entries()[local_date][s.id]).toMatchObject(entries[i]);
    await store.open(local_date, pain)({});
    await refresh();
    expect(dayInfo(store.entries()[local_date]).count).toBe(6);
    for (const [i, s] of sections.entries())
      if (s !== pain) expect(store.entries()[local_date][s.id]).toMatchObject(entries[i]);
  },
);
it('stores only missing steps on retry and chains each operation once', async () => {
  const { store, sync } = setup();
  await store.reload();
  await sync.pause('locked');
  const insert = sync.enqueueInsert.bind(sync);
  vi.spyOn(sync, 'enqueueInsert')
    .mockImplementationOnce(insert)
    .mockImplementationOnce(insert)
    .mockRejectedValueOnce(new Error());
  const save = store.open(date, pain);
  const value = {
    symptoms: { headache: { intensity: 1 }, other: { text: 'Ejemplo' }, joint: {} },
  } as const;
  await expect(save(value)).rejects.toThrow();
  expect(await sync.localEntries('diary_symptom')).toHaveLength(0);
  await save(value);
  const rows = await sync.pendingSummary();
  expect(rows.map((r) => r.table)).toEqual(['diary_day', 'diary_section', 'diary_symptom']);
  expect((await sync.localEntries('diary_section'))[0].dependsOn).toEqual([rows[0].opId]);
  expect((await sync.localEntries('diary_symptom'))[0].dependsOn).toEqual([rows[1].opId]);
  expect(await save(value)).toBe(false);
  expect(await sync.pendingSummary()).toHaveLength(3);
});
it('saves a second section during the first send, without delaying storage', async () => {
  const { store, server, sync, refresh } = setup();
  server.seed('diary_day', day);
  await store.reload();
  const started = latch(),
    response = latch();
  const insert = server.insert.bind(server);
  vi.spyOn(server, 'insert').mockImplementationOnce(async (...args) => {
    started.release();
    await response.wait;
    return insert(...args);
  });
  await store.open(date, pain)({ quick: 'no_symptoms' });
  await started.wait;
  await store.open(date, energy)({ energy: 4 });
  expect(await sync.pendingSummary()).toHaveLength(3);
  response.release();
  await refresh();
  expect(await sync.conflicts()).toHaveLength(0);
  expect(server.rows('diary_day').get('day')).toMatchObject({ energy: 4, version: 4 });
  expect([...server.rows('diary_section').values()].map((r) => r['section'])).toEqual([
    'pain',
    'energy',
  ]);
});
describe('energy finishes storing after the pain confirmation', () => {
  async function saveBoth(remoteEdit: boolean) {
    const memory = memoryOutboxFactory();
    const confirmingPain = latch();
    const writingEnergy = latch();
    const finishWrite = latch();
    const { store, server, sync, refresh } = setup(async (userId) => {
      const outbox = await memory.factory(userId);
      const commit = outbox.commit.bind(outbox);
      // Hold the first confirmation until the day write has entered local storage.
      vi.spyOn(outbox, 'commit').mockImplementationOnce(async (writes) => {
        confirmingPain.release();
        await writingEnergy.wait;
        return commit(writes);
      });
      const add = outbox.add.bind(outbox);
      vi.spyOn(outbox, 'add').mockImplementation(async (entry) => {
        if (entry.table === 'diary_day') {
          writingEnergy.release();
          await finishWrite.wait;
          expect(entry.baseVersion).toBe(1);
        }
        return add(entry);
      });
      return outbox;
    });
    server.seed('diary_day', day);
    await store.reload();
    const confirmed = firstValueFrom(sync.confirmed$);
    await store.open(date, pain)({ quick: 'no_symptoms' });
    await confirmingPain.wait;
    const saving = store.open(date, energy)({ energy: 4 });
    expect(await confirmed).toMatchObject({
      table: 'diary_section',
      parent: { id: day.id, ownStep: { from: 1, to: 2 } },
    });
    expect(await sync.localEntries('diary_day')).toHaveLength(0);
    if (remoteEdit) server.touch('diary_day', day.id, { mood: 3 });
    finishWrite.release();
    await saving;
    await refresh();
    return { store, server, sync };
  }

  it('follows the confirmed day version and sends both sections without a conflict', async () => {
    const { server, sync } = await saveBoth(false);
    expect(await sync.conflicts()).toEqual([]);
    expect(await sync.pendingSummary()).toEqual([]);
    expect(server.rows('diary_day').get(day.id)).toMatchObject({ energy: 4, version: 4 });
    expect([...server.rows('diary_section').values()]).toMatchObject([
      { day_id: day.id, section: 'pain', state: 'no_symptoms' },
      { day_id: day.id, section: 'energy', state: 'recorded' },
    ]);
  });

  it('stops at another device’s edit and leaves the server day and pain intact', async () => {
    const { server, sync, store } = await saveBoth(true);
    expect(await sync.conflicts()).toMatchObject([
      {
        table: 'diary_day',
        type: 'changed',
        local: { energy: 4 },
        server: { mood: 3, version: 3 },
      },
    ]);
    expect(store.statusFor(date, energy)).toBe('conflict');
    expect(server.rows('diary_day').get(day.id)).toMatchObject({ mood: 3, version: 3 });
    expect(server.rows('diary_day').get(day.id)?.['energy']).toBeUndefined();
    expect([...server.rows('diary_section').values()]).toMatchObject([
      { day_id: day.id, section: 'pain', state: 'no_symptoms' },
    ]);
  });
});
it('advances the open form only by confirmed parent steps and sends just changed columns', async () => {
  const { store, server, sync, refresh } = setup();
  server.seed('diary_day', { ...day, water_ml: 700, energy: '3', sleep_h: '0.0' });
  server.seed('diary_section', { id: 'h', day_id: 'day', section: 'hydration', state: 'recorded' });
  server.seed('diary_section', {
    id: 's',
    day_id: 'day',
    section: 'energy',
    state: 'recorded',
    section_notes: 'Reservado',
  });
  server.seed('diary_symptom', {
    id: 'z',
    day_id: 'day',
    category: 'pain',
    kind: 'joint',
    intensity: '0',
  });
  await store.reload();
  expect(dayInfo(store.entries()[date]).count).toBe(1);
  expect(store.entries()[date].energy).toMatchObject({ energy: 3, sleepH: 0 });
  const save = store.open(date, energy);
  await store.open(date, pain)({ quick: 'no_symptoms' });
  await refresh();
  const send = vi.spyOn(sync, 'enqueueSave');
  await save({ energy: 5, sleepH: 0 });
  await refresh();
  expect(send.mock.calls[0].slice(0, 4)).toEqual(['diary_day', 'day', 2, { energy: 5 }]);
  await save({ quick: 'as_usual' });
  await refresh();
  expect(server.rows('diary_day').get('day')).toMatchObject({
    water_ml: 700,
    energy: null,
    sleep_h: null,
  });
  expect(server.rows('diary_section').get('s')).toMatchObject({
    state: 'as_usual',
    section_notes: 'Reservado',
  });
  expect(server.rows('diary_section').get('h')?.['version']).toBe(1);
  expect(server.rows('diary_symptom').get('z')?.['version']).toBe(1);
});
it('changes intensity, deletes just one symptom, clears and registers with new ids', async () => {
  const { store, server, refresh } = setup();
  await store.reload();
  const save = store.open(date, bowel);
  await save({ symptoms: { constipation: { intensity: 1 }, diarrhoea: { intensity: 2 } } });
  await refresh();
  const ids = [...server.rows('diary_symptom').keys()];
  const old = [...server.rows('diary_section').keys()][0];
  await save({ symptoms: { constipation: { intensity: 3 } } });
  await refresh();
  expect(server.rows('diary_symptom').get(ids[0])?.['intensity']).toBe(3);
  expect(server.rows('diary_symptom').has(ids[1])).toBe(false);
  await save({});
  await refresh();
  expect(server.rows('diary_symptom').size).toBe(0);
  expect(server.rows('diary_section').size).toBe(0);
  await save({ symptoms: { constipation: { intensity: 1 } } });
  await refresh();
  expect(server.rows('diary_day').size).toBe(1);
  expect(server.rows('diary_section').has(old)).toBe(false);
  expect(server.rows('diary_symptom').has(ids[0])).toBe(false);
});
it.each(['network failure', 'rejection'])(
  'registers again from a new editor only after the removal, after a %s',
  async (failure) => {
    const { store, server, sync, refresh } = setup();
    server.seed('diary_day', day);
    server.seed('diary_section', { id: 's', day_id: 'day', section: 'pain', state: 'recorded' });
    server.seed('diary_symptom', {
      id: 'y',
      day_id: 'day',
      category: 'pain',
      kind: 'joint',
      intensity: 2,
    });
    await store.reload();
    await sync.pause('locked');
    await store.open(date, pain)({});
    await store.reload();
    await store.open(date, pain)({ symptoms: { joint: { intensity: 3 } } });
    const rejected = failure === 'rejection';
    server.failNext('remove', rejected ? { code: '23514' } : { httpStatus: 0 });
    await sync.resume('locked');
    await refresh();
    expect(await sync.conflicts()).toEqual([]);
    expect(server.rows('diary_section').has('s')).toBe(true);
    if (rejected) {
      expect(store.statusFor(date, pain)).toBe('failed');
      await store.retry('diary_section', 's');
      await refresh();
      expect(sync.state().complete).toBe(true);
      expect(server.rows('diary_section').has('s')).toBe(false);
      expect([...server.rows('diary_symptom').values()]).toMatchObject([{ intensity: 3 }]);
    }
  },
);
it('keeps external values without a section and rejects invalid reads', async () => {
  const { store, server } = setup();
  server.seed('diary_day', { ...day, mood: '4', sleep_h: '7.25' });
  await store.reload();
  expect(store.problem()).toBe('error');
  expect(store.known()).toBe(false);
  server.touch('diary_day', 'day', { sleep_h: '7.5' });
  await store.reload();
  expect(dayInfo(store.entries()[date]).count).toBe(2);
  server.touch('diary_day', 'day', { mood: 'no' });
  await store.reload();
  expect(store.problem()).toBe('error');
  expect(store.entries()[date].general?.mood).toBe(4);
});
it('repeats all three reads exactly once for a day created between reads', async () => {
  const { store, server } = setup();
  const list = server.list.bind(server);
  vi.spyOn(server, 'list').mockImplementationOnce((table, filter) => {
    const first = list(table, filter);
    server.seed('diary_day', day);
    server.seed('diary_section', { id: 's', section: 'general', state: 'as_usual', day_id: 'day' });
    return first;
  });
  await store.reload();
  expect(server.calls.filter((c) => c.call === 'list')).toHaveLength(6);
  expect(store.problem()).toBeNull();
  expect(store.entries()[date].general?.quick).toBe('as_usual');
});
it('blocks until a complete read, then allows offline writes', async () => {
  const { store, server, sync } = setup();
  const list = vi
    .spyOn(server, 'list')
    .mockResolvedValue({ ok: false, error: { httpStatus: 0, code: null } });
  await store.reload();
  expect(store.problem()).toBe('offline');
  await expect(store.open(date, notes)({ notes: 'Ejemplo' })).rejects.toThrow();
  list.mockRestore();
  await store.reload();
  await sync.pause('locked');
  server.failNext('list', { httpStatus: 0 });
  await store.reload();
  await store.open(date, general)({ quick: 'as_usual' });
  expect((await sync.localEntries('diary_day'))[0].payload).toEqual({
    id: expect.any(String),
    local_date: date,
  });
});
it('drops all rows when the session ends during a read', async () => {
  const { server, store } = setup();
  server.seed('diary_day', day);
  await store.reload();
  const gate = latch(),
    list = server.list.bind(server);
  vi.spyOn(server, 'list').mockImplementationOnce(async (...args) => {
    await gate.wait;
    return list(...args);
  });
  const read = store.reload();
  await settle();
  (TestBed.inject(SessionService).state$ as BehaviorSubject<SessionState>).next('signed-out');
  gate.release();
  await read;
  expect(store.known()).toBe(false);
  expect(store.entries()).toEqual({});
});
it.each(['diary_day', 'diary_section', 'diary_symptom'] as const)(
  'offers a choice for duplicate %s',
  async (table) => {
    const { server, store, sync, refresh } = setup();
    if (table !== 'diary_day') server.seed('diary_day', day);
    if (table === 'diary_symptom')
      server.seed('diary_section', {
        id: 's',
        day_id: 'day',
        section: 'digestive',
        state: 'recorded',
      });
    await store.reload();
    const save = store.open(date, digestive);
    server.seed(
      table,
      table === 'diary_day'
        ? day
        : table === 'diary_section'
          ? { id: 's', day_id: 'day', section: 'digestive', state: 'recorded' }
          : { id: 'other', day_id: 'day', category: 'digestive', kind: 'nausea', intensity: 3 },
    );
    await save({ symptoms: { nausea: { intensity: 1 } } });
    await refresh();
    const [conflict] = await sync.conflicts();
    expect(conflict).toMatchObject({ type: 'duplicate', table });
    expect(compare(conflict, 'UTC', () => date).blocks).toHaveLength(2);
    expect(store.canEdit(date, digestive)).toBe(false);
  },
);
it('does not overwrite a change from another device while editing', async () => {
  const { server, store, sync, refresh } = setup();
  server.seed('diary_day', { ...day, appetite: 2 });
  await store.reload();
  const save = store.open(date, appetite);
  server.touch('diary_day', 'day', { appetite: 4, notes: 'Otra nota' });
  await store.reload();
  await save({ appetite: 3 });
  await refresh();
  expect(server.rows('diary_day').get('day')).toMatchObject({ appetite: 4, notes: 'Otra nota' });
  expect((await sync.conflicts())[0]).toMatchObject({ type: 'changed', local: { appetite: 3 } });
  expect(store.canEdit(date, appetite)).toBe(false);
});

it('blocks only sections affected by a rejected patch and offers retry', async () => {
  const { server, store, sync, refresh } = setup();
  server.seed('diary_day', { ...day, energy: 3 });
  await store.reload();
  server.failNext('save', { code: '23514' });
  await store.open(date, energy)({ energy: 4 });
  await refresh();
  expect(store.statusFor(date, energy)).toBe('failed');
  expect(store.canEdit(date, notes)).toBe(false);
  expect(store.canEdit(date, bowel)).toBe(true);
  await store.retry('diary_day', 'day');
  await refresh();
  expect(store.canEdit(date, energy)).toBe(true);
  expect(sync.state().complete).toBe(true);
});
it('does not replace a day another device created while an empty editor was open', async () => {
  const { server, store, sync, refresh } = setup();
  await store.reload();
  const save = store.open(date, general);
  server.seed('diary_day', { ...day, mood: 2 });
  await store.reload();
  await save({ mood: 5 });
  await refresh();
  expect(server.rows('diary_day').get(day.id)?.['mood']).toBe(2);
  expect((await sync.conflicts())[0].type).toBe('duplicate');
});
it('does not write unchanged external values or lose protected data', async () => {
  const { server, store, sync } = setup();
  server.seed('diary_day', { ...day, overall: 2 });
  server.seed('diary_section', {
    id: 's',
    day_id: 'day',
    section: 'pain',
    state: 'no_symptoms',
    section_notes: 'Ejemplo',
  });
  server.seed('diary_symptom', {
    id: 'z',
    day_id: 'day',
    category: 'pain',
    kind: 'joint',
    intensity: 0,
  });
  await store.reload();
  expect(await store.open(date, general)({ overall: 2 })).toBe(false);
  await expect(store.open(date, pain)({})).rejects.toThrow();
  await expect(store.open(date, pain)({ symptoms: { joint: { intensity: 1 } } })).rejects.toThrow();
  expect(await sync.pendingSummary()).toEqual([]);
});
it('rejects a persistent orphan after two reads', async () => {
  const { server, store } = setup();
  server.seed('diary_symptom', {
    id: 's',
    day_id: 'missing',
    category: 'pain',
    kind: 'joint',
    intensity: 1,
  });
  await store.reload();
  expect(store.problem()).toBe('error');
  expect(store.known()).toBe(false);
  expect(server.calls.filter((c) => c.call === 'list')).toHaveLength(6);
});
it('resumes a missing section without duplicating a successful day write', async () => {
  const { store, sync } = setup();
  await store.reload();
  await sync.pause('locked');
  const save = store.open(date, notes);
  const insert = sync.enqueueInsert.bind(sync);
  vi.spyOn(sync, 'enqueueInsert').mockImplementationOnce(insert).mockRejectedValueOnce(new Error());
  await expect(save({ notes: 'Ejemplo' })).rejects.toThrow();
  await save({ notes: 'Ejemplo' });
  expect((await sync.pendingSummary()).map((r) => r.table)).toEqual(['diary_day', 'diary_section']);
});

it('queues concurrent sections of a new day once and clears only the edited columns', async () => {
  const { store, server, sync, refresh } = setup();
  await store.reload();
  await sync.pause('locked');
  const saveEnergy = store.open(date, energy);
  const saveGeneral = store.open(date, general);
  await Promise.all([
    saveEnergy({ energy: 4, sleepQuality: 3, sleepH: 7 }),
    saveGeneral({ mood: 5 }),
  ]);
  await saveEnergy({});
  const pending = await sync.localEntries('diary_day');
  expect(pending.map((e) => e.kind)).toEqual(['insert', 'save', 'save']);
  expect(pending[2].payload).toEqual({ energy: null, sleep_quality: null, sleep_h: null });
  await sync.resume('locked');
  await refresh();
  expect(server.rows('diary_day').size).toBe(1);
  expect(store.entries()[date].general?.mood).toBe(5);
  expect(dayInfo(store.entries()[date]).count).toBe(1);
});
