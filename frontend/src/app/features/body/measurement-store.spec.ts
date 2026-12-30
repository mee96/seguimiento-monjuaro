import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../../core/auth/session.service';
import { RecordsService } from '../../core/sync/records.service';
import { SyncService, SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { NOW, ZONE } from '../../shared/clock';
import { treatmentProviders, settle } from '../treatment/treatment-testing';
import { Conflicts } from '../conflicts/conflicts';
import { BodyPage } from './body-page';
import { MeasurementForm } from './measurement-form';
import { MeasurementStore } from './measurement-store';
import { readValue, readZone, writeValue, writeZone } from './measurement-mapping';
import { Measurement, zones } from './measurements';
const value: Measurement = {
  id: 'one',
  zoneId: 'leftArm',
  measuredOn: '2027-03-28',
  valueCm: 28.5,
  isHistorical: false,
};
const zone = writeZone('leftArm', 'left');
const table = 'measurement_value';
const area = 'measurement_zone';
function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ...treatmentProviders(),
      { provide: NOW, useValue: () => new Date('2027-12-03T12:00Z') },
      { provide: ZONE, useValue: () => 'Europe/Madrid' },
    ],
  });
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  const sync = TestBed.inject(SyncService);
  const store = TestBed.inject(MeasurementStore);
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const info: { edit?: string } = {};
  vi.spyOn(router, 'currentNavigation').mockReturnValue({ extras: { info } } as ReturnType<
    typeof router.currentNavigation
  >);
  return { server, sync, store, navigate, info };
}
function form() {
  const fixture = TestBed.createComponent(MeasurementForm);
  const root = fixture.nativeElement as HTMLElement;
  fixture.detectChanges();
  function fill(selector: string, value: string) {
    const input = root.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
  function click(text: string) {
    Array.from(root.querySelectorAll('button'))
      .find((b) => b.textContent.trim() === text)!
      .click();
    fixture.detectChanges();
  }
  function submit() {
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
  }
  return { root, click, fill, submit, fixture };
}

function seed(server: FakeServer) {
  server.seed(area, zone);
  server.seed(table, writeValue(value, 'left'));
}
it('maps all nine name and side pairs and preserves calendar dates and decimal precision', () => {
  expect(zone).toEqual({
    id: 'left',
    name: 'Brazo',
    side: 'left',
    sort_order: 6,
    view: 'front',
    active: true,
    tape_instructions: null,
  });
  zones.forEach(({ id }, index) => {
    const row = writeZone(id, 'id');
    expect(row['sort_order']).toBe(index + 1);
    expect(readZone(row).key).toBe(id);
  });
  const row = writeValue(value, 'left');
  expect(row).toEqual({
    id: 'one',
    zone_id: 'left',
    measured_on: '2027-03-28',
    session_id: null,
    value_cm: 28.5,
    is_historical: false,
  });
  expect(readValue(row, 'leftArm')).toEqual(value);
  expect(readValue({ ...row, value_cm: '28.5' }, 'leftArm')).toEqual(value);
  for (const invalid of ['28.55', '28x', null, false, 201, 9])
    expect(() => readValue({ ...row, value_cm: invalid }, 'leftArm')).toThrow();
  expect(() => readValue({ ...row, measured_on: '2027-02-29' }, 'leftArm')).toThrow();
  expect(() => readValue({ ...row, is_historical: 1 }, 'leftArm')).toThrow();
  expect(() => readZone({ ...zone, side: null })).toThrow();
});
it('ignores a custom zone and its values, keeping the last good read on malformed data', async () => {
  const { server, store } = setup();
  seed(server);
  server.seed(area, { ...zone, id: 'custom', name: 'Otra' });
  server.seed(table, { ...writeValue(value, 'custom'), id: 'custom-value', value_cm: 'invalid' });
  await store.reload();
  expect(store.known()).toBe(true);
  expect(store.rows()).toEqual([value]);
  server.touch(table, 'one', { value_cm: 'invalid' });
  await store.reload();
  expect(store.problem()).toBe('error');
  expect(store.rows()).toEqual([value]);
});
it('requires a complete first read and reuses a pending zone across both Madrid clock changes', async () => {
  const { server, store, sync } = setup();
  const offline = { ok: false, error: { httpStatus: 0, code: null } } as const;
  const list = vi.spyOn(server, 'list').mockResolvedValue(offline);
  await store.reload();
  const f = form();
  expect(f.root.querySelector('form')).toBeNull();
  expect(f.root.textContent).toContain(
    'Hace falta conexión para comprobar las medidas de ese día.',
  );
  const body = TestBed.createComponent(BodyPage);
  body.detectChanges();
  expect(body.nativeElement.textContent).not.toMatch(/Sin registrar|Línea base/);
  list.mockRestore();
  await store.reload();
  const lost = vi.spyOn(server, 'list').mockResolvedValue(offline);
  const insert = vi.spyOn(server, 'insert').mockResolvedValue(offline);
  await store.reload();
  f.fixture.detectChanges();
  f.fill('[type=date]', value.measuredOn);
  f.fill('#leftArm', '28,5');
  f.submit();
  await settle();
  await store.prepare([{ ...value, measuredOn: '2027-10-31' }])();
  await settle();
  const parents = await sync.localEntries(area);
  expect(parents).toHaveLength(1);
  const entries = await sync.localEntries(table);
  expect(entries.map((e) => e.payload?.['measured_on'])).toEqual(['2027-03-28', '2027-10-31']);
  for (const e of entries) expect(e.dependsOn).toEqual([parents[0].opId]);
  body.detectChanges();
  expect(body.nativeElement.textContent).toContain('Pendiente de enviar');
  lost.mockRestore();
  insert.mockRestore();
  window.dispatchEvent(new Event('online'));
  await settle();
  await sync.flush();
  await settle();
  expect(server.calls.filter((c) => c.call === 'insert').map((c) => c.table)).toEqual([
    area,
    table,
    table,
  ]);
  expect(store.rows().map((r) => store.status(r))).toEqual(['synced', 'synced']);
});
it('resumes at the second value after a storage failure and ignores a second press', async () => {
  const { store, sync, server, navigate } = setup();
  await store.reload();
  const enqueue = sync.enqueueInsert.bind(sync);
  const insert = vi
    .spyOn(sync, 'enqueueInsert')
    .mockImplementationOnce(enqueue)
    .mockImplementationOnce(enqueue)
    .mockImplementationOnce(enqueue)
    .mockRejectedValueOnce(new Error());
  const f = form();
  f.click('Hoy');
  f.fill('#neck', '32');
  f.fill('#leftArm', '28,5');
  f.fill('#rightArm', '29');
  f.submit();
  f.submit();
  await settle();
  f.fixture.detectChanges();
  expect(navigate).not.toHaveBeenCalled();
  expect(f.root.textContent).toContain('No se ha podido guardar');
  expect(
    Array.from(f.root.querySelectorAll<HTMLInputElement>('[inputmode=decimal]'))
      .map((i) => i.value)
      .filter(Boolean),
  ).toEqual(['32', '28,5', '29']);
  f.submit();
  await settle();
  await sync.flush();
  await settle();
  expect(insert.mock.calls[4]).toEqual(insert.mock.calls[3]);
  expect(insert).toHaveBeenCalledTimes(7);
  expect(server.rows(area).size).toBe(3);
  expect(server.rows(table).size).toBe(3);
  expect(navigate).toHaveBeenCalledOnce();
});
it('retries the rejected parent before sending the blocked measurement', async () => {
  const { server, store, sync } = setup();
  await store.reload();
  server.failNext('insert', { code: '23514' });
  await store.prepare([value])();
  await settle();
  expect((await sync.localEntries(area))[0].state).toBe('failed');
  expect((await sync.localEntries(table))[0].state).toBe('pending');
  expect(store.editable(store.rows()[0])).toBe(false);
  await store.retry(table, store.rows()[0].id);
  await sync.flush();
  await settle();
  expect(server.calls.filter((c) => c.call === 'insert').map((c) => c.table)).toEqual([
    area,
    area,
    table,
  ]);
  expect(store.status(store.rows()[0])).toBe('synced');
});
it.each([area, table] as const)(
  'offers a choice for a duplicate %s without overwriting the other device',
  async (target) => {
    const { server, store, sync } = setup();
    if (target === table) server.seed(area, zone);
    await store.reload();
    seed(server);
    await store.prepare([{ ...value, valueCm: 30.2 }])();
    await sync.flush();
    await settle();
    expect(await sync.conflicts()).toMatchObject([{ table: target, type: 'duplicate' }]);
    expect(server.rows(area).size).toBe(1);
    expect(server.rows(table).get('one')?.['value_cm']).toBe(28.5);
    const fixture = TestBed.createComponent(Conflicts);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('article').textContent;
    expect(card).toContain('Brazo');
    expect(card).toContain('Quedarme con lo del servidor');
    if (target === table) {
      expect(card).toContain('28 de marzo de 2027');
      expect(card).toContain('30,2 cm');
      expect(card).toContain('28,5 cm');
    }
  },
);
it('clears both tables and discards an in-flight read when the session ends', async () => {
  const { server, store } = setup();
  seed(server);
  await store.reload();
  const reader = TestBed.inject(RecordsService);
  const load = reader.load.bind(reader);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(reader, 'load').mockImplementationOnce(async (table) => {
    const result = await load(table);
    await gate;
    return result;
  });
  const running = store.reload();
  await settle();
  (TestBed.inject(SessionService).state$ as BehaviorSubject<SessionState>).next('signed-out');
  release();
  await running;
  expect(store.known()).toBe(false);
  expect(store.rows()).toEqual([]);
  expect(store.zoneName('left')).toBeUndefined();
});

it.each(['own', 'external', 'failed', 'conflict'])(
  'keeps the opening version across a previous edit: %s',
  async (mode) => {
    const { server, sync, info, navigate, store } = setup();
    seed(server);
    await store.reload();
    info.edit = value.id;
    await sync.pause('locked');
    await sync.enqueueSave(table, value.id, 1, { value_cm: 29 });
    await store.reload();
    const f = form();
    f.fill('#leftArm', '30,2');
    if (mode === 'failed') server.failNext('save', { code: '23514' });
    if (mode === 'conflict') server.touch(table, value.id, { value_cm: 31 });
    await sync.resume('locked');
    await sync.flush();
    if (mode === 'external') server.touch(table, value.id, { value_cm: 31 });
    await store.reload();
    f.fixture.detectChanges();
    const save = vi.spyOn(sync, 'enqueueSave');
    f.submit();
    await settle();
    await sync.flush();
    await settle();
    f.fixture.detectChanges();
    if (mode === 'own' || mode === 'external') {
      expect(save.mock.calls[0]).toEqual([table, value.id, 2, { value_cm: 30.2 }]);
      expect(server.rows(table).get(value.id)?.['value_cm']).toBe(mode === 'own' ? 30.2 : 31);
      expect(await sync.conflicts()).toHaveLength(mode === 'own' ? 0 : 1);
      return;
    }
    expect(save).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(f.root.querySelector<HTMLInputElement>('#leftArm')?.value).toBe('30,2');
    expect(f.root.textContent).toContain(
      mode === 'failed' ? 'El servidor no ha aceptado' : 'Este registro tiene dos versiones',
    );
    expect(f.root.querySelector<HTMLButtonElement>('[type=submit]')?.disabled).toBe(true);
    expect(store.editable(store.rows()[0])).toBe(false);
  },
);
