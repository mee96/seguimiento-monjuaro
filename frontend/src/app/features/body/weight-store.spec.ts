import { JsonObject } from '../../core/sync/sync-types';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../../core/auth/session.service';
import { RecordsService } from '../../core/sync/records.service';
import { SyncService, SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { NOW, ZONE } from '../../shared/clock';
import { treatmentProviders, settle } from '../treatment/treatment-testing';
import { BodyPage } from './body-page';
import { WeighIn } from './weigh-in';
import { Reading, scales } from './weight';
import { WeightStore } from './weight-store';
import { readReading, writeReading } from './weight-mapping';

const reading: Reading = {
  id: 'one',
  method: 'bia',
  measuredAt: '2027-01-03T08:12:34.123456+01:00',
  deviceId: 'gym',
  weightKg: 70.25,
  fatPct: 22.3,
  muscleKg: 41.35,
  waterPct: 51.1,
  visceralFat: 0,
  isHistorical: false,
  isRepeat: false,
  notes: '',
};
const gym = {
  id: 'gym',
  name: 'Otra etiqueta',
  kind: 'gym_scale',
  active: true,
  created_at: '2027-01-01T10:00:00Z',
};
function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ...treatmentProviders(),
      { provide: NOW, useValue: () => new Date('2027-01-03T12:00Z') },
      { provide: ZONE, useValue: () => 'UTC' },
    ],
  });
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  const sync = TestBed.inject(SyncService);
  const store = TestBed.inject(WeightStore);
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const info: { edit?: string } = {};
  vi.spyOn(router, 'currentNavigation').mockReturnValue({ extras: { info } } as ReturnType<
    typeof router.currentNavigation
  >);
  return { server, sync, store, navigate, info };
}
function form() {
  const fixture = TestBed.createComponent(WeighIn);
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
it('maps numeric text, nulls and server instants without rounding', () => {
  const row = writeReading(reading);
  expect(row).toEqual({
    id: 'one',
    method: 'bia',
    measured_at: reading.measuredAt,
    device_id: 'gym',
    weight_kg: 70.25,
    fat_pct: 22.3,
    muscle_kg: 41.35,
    water_pct: 51.1,
    visceral_fat: 0,
    is_repeat: false,
    is_historical: false,
    notes: null,
  });
  expect(readReading({ ...row, weight_kg: '70.25', fat_pct: '22.3', visceral_fat: '0.0' })).toEqual(
    reading,
  );
  const plain = {
    ...reading,
    deviceId: null,
    method: 'weight_only' as const,
    measuredAt: '2027-01-03T08:12Z',
    fatPct: null,
    muscleKg: null,
    waterPct: null,
    visceralFat: null,
  };
  expect(readReading(writeReading(plain))).toEqual(plain);
  const invalidRows: JsonObject[] = [
    { weight_kg: '70x' },
    { fat_pct: '' },
    { muscle_kg: 80 },
    { water_pct: 90 },
    { is_repeat: 0 },
    { notes: false },
    { measured_at: '2027-02-30T00:00Z' },
    { device_id: null },
  ];
  for (const invalid of invalidRows) expect(() => readReading({ ...row, ...invalid })).toThrow();
});
it('rejects an unreadable snapshot and keeps the previous rows', async () => {
  const { server, store } = setup();
  server.seed('device', gym);
  server.seed('body_reading', writeReading(reading));
  await store.reload();
  server.touch('body_reading', 'one', { visceral_fat: 'invalid' });
  await store.reload();
  expect(store.problem()).toBe('error');
  expect(store.rows()).toEqual([reading]);
});
it('starts offline, stores a first reading and reuses the pending scale before reconnecting', async () => {
  const { server, sync, store, navigate } = setup();
  const offline = { ok: false, error: { httpStatus: 0, code: null } } as const;
  const list = vi.spyOn(server, 'list').mockResolvedValue(offline);
  const insert = vi.spyOn(server, 'insert').mockResolvedValue(offline);
  await store.reload();
  const body = TestBed.createComponent(BodyPage);
  body.detectChanges();
  const root = body.nativeElement as HTMLElement;
  expect(root.textContent).not.toContain('Todavía no hay pesajes');
  const f = form();
  expect(f.root.textContent).toContain(
    'Sin conexión. No se puede comparar con el pesaje anterior.',
  );
  expect(f.root.textContent).toContain(
    'Hace falta conexión para comprobar la primera toma de ese día.',
  );
  f.click('Ahora');
  f.fill('[type=time]', '10:00');
  expect(f.root.querySelector<HTMLInputElement>('[role=switch]')!.disabled).toBe(true);
  f.click('Solo peso');
  f.click(scales.gym);
  f.fill('#weight', '70,25');
  f.submit();
  await settle();
  expect(navigate).toHaveBeenCalledOnce();
  body.detectChanges();
  expect(root.querySelector('article')?.textContent).toContain('Pendiente de enviar');
  expect(root.querySelector('article')?.textContent).not.toContain('Línea base');
  expect(store.firsts()).toEqual([]);
  const next = form();
  next.click('Ahora');
  expect(next.root.querySelector<HTMLInputElement>('[role=switch]')!.disabled).toBe(false);
  await store.prepare({ ...reading, measuredAt: '2027-01-03T11:00Z', isRepeat: true })!();
  await settle();
  const devices = await sync.localEntries('device');
  expect(devices).toHaveLength(1);
  const rows = await sync.localEntries('body_reading');
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.dependsOn).toEqual([devices[0].opId]);
    expect(row.payload?.['device_id']).toBe(devices[0].rowId);
  }
  list.mockRestore();
  insert.mockRestore();
  window.dispatchEvent(new Event('online'));
  await settle();
  await sync.flush();
  await settle();
  expect(server.calls.filter((c) => c.call === 'insert').map((c) => c.table)).toEqual([
    'device',
    'body_reading',
    'body_reading',
  ]);
  expect(store.firsts()).toHaveLength(1);
  expect(store.rows().map((r) => store.status(r))).toEqual(['synced', 'synced']);
});
it('resumes a failed local write after the device, ignoring double submit', async () => {
  const { sync, server, store, navigate } = setup();
  await store.reload();
  const enqueue = sync.enqueueInsert.bind(sync);
  const insert = vi
    .spyOn(sync, 'enqueueInsert')
    .mockImplementationOnce(enqueue)
    .mockRejectedValueOnce(new Error());
  const f = form();
  f.click('Ahora');
  f.click('Solo peso');
  f.click(scales.gym);
  f.fill('#weight', '78,50');
  f.submit();
  f.submit();
  expect(f.root.querySelector<HTMLButtonElement>('[type=submit]')!.disabled).toBe(true);
  await settle();
  f.fixture.detectChanges();
  expect(navigate).not.toHaveBeenCalled();
  expect(f.root.textContent).toContain('No se ha podido guardar en este dispositivo.');
  expect(f.root.querySelector<HTMLInputElement>('#weight')!.value).toBe('78,50');
  f.submit();
  await settle();
  expect(insert.mock.calls[2]).toEqual(insert.mock.calls[1]);
  expect(insert).toHaveBeenCalledTimes(3);
  expect(server.rows('device').size).toBe(1);
  expect(server.rows('body_reading').size).toBe(1);
  expect(navigate).toHaveBeenCalledOnce();
});
it('retries a rejected scale from its blocked reading', async () => {
  const { sync, server, store } = setup();
  await store.reload();
  server.failNext('insert', { code: '23514' });
  await store.prepare(reading)!();
  await settle();
  expect((await sync.localEntries('device'))[0].state).toBe('failed');
  expect((await sync.localEntries('body_reading'))[0].state).toBe('pending');
  expect(store.editable(store.rows()[0])).toBe(false);
  const body = TestBed.createComponent(BodyPage);
  body.detectChanges();
  const article = (body.nativeElement as HTMLElement).querySelector('article')!;
  expect(article.textContent).toContain('Pendiente de enviar.');
  expect(article.textContent).toContain('El servidor no lo ha aceptado.');
  expect(article.textContent).toContain('Volver a intentar');
  expect(article.textContent).not.toContain('Editar');
  article.querySelector('button')!.click();
  await settle();
  await sync.flush();
  await settle();
  expect(server.calls.filter((c) => c.call === 'insert').map((c) => c.table)).toEqual([
    'device',
    'device',
    'body_reading',
  ]);
  expect(store.status(store.rows()[0])).toBe('synced');
});
it('uses the oldest active gym scale, breaking ties by id, and preserves both originals', async () => {
  const { server, store, sync, info } = setup();
  for (const device of [
    gym,
    { ...gym, id: 'b', created_at: '2026-01-01T10:00Z' },
    { ...gym, id: 'a', created_at: '2026-01-01T11:00+01:00' },
    { ...gym, id: 'inactive', active: false, created_at: '2020-01-01T00:00Z' },
  ])
    server.seed('device', device);
  server.seed('body_reading', writeReading(reading));
  server.seed('body_reading', writeReading({ ...reading, id: 'two', deviceId: 'b' }));
  await store.reload();
  expect(store.rows().map((r) => store.scale(r))).toEqual([scales.gym, scales.gym]);
  await store.prepare({ ...reading, id: 'three' })!();
  await settle();
  expect(server.rows('body_reading').get('three')?.['device_id']).toBe('a');
  info.edit = 'one';
  const save = vi.spyOn(sync, 'enqueueSave');
  const f = form();
  f.click('Solo peso');
  f.submit();
  await settle();
  expect(save.mock.calls[0][3]).toEqual({
    method: 'weight_only',
    fat_pct: null,
    water_pct: null,
    muscle_kg: null,
    visceral_fat: null,
  });
  expect(server.rows('body_reading').get('one')).toMatchObject({
    device_id: 'gym',
    measured_at: reading.measuredAt,
  });
  expect(server.rows('device').size).toBe(4);
});
it('sends only changed notes with the opening version and retains a concurrent server edit', async () => {
  const { server, store, sync, info } = setup();
  server.seed('device', gym);
  server.seed('body_reading', writeReading(reading));
  await store.reload();
  info.edit = 'one';
  const f = form();
  f.fill('#notes', 'Local');
  server.touch('body_reading', 'one', { notes: 'Otra nota' });
  await store.reload();
  const save = vi.spyOn(sync, 'enqueueSave');
  f.submit();
  await settle();
  expect(save.mock.calls[0].slice(0, 4)).toEqual(['body_reading', 'one', 1, { notes: 'Local' }]);
  expect(server.rows('body_reading').get('one')?.['notes']).toBe('Otra nota');
  expect(store.status(store.rows()[0])).toBe('conflict');
  expect(store.editable(store.rows()[0])).toBe(false);
});
it('clears both tables and discards an in-flight read when the session ends', async () => {
  const { server, store } = setup();
  server.seed('device', gym);
  server.seed('body_reading', writeReading(reading));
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
  expect(store.scale(reading)).not.toBe(scales.gym);
});
it('retries a rejected reading without a scale and never allows editing the rejection', async () => {
  const { server, store } = setup();
  await store.reload();
  server.failNext('insert', { code: '23514' });
  await store.prepare({ ...reading, method: 'weight_only', deviceId: null })!();
  await settle();
  expect(store.status(store.rows()[0])).toBe('failed');
  expect(store.editable(store.rows()[0])).toBe(false);
  await store.retry('body_reading', 'one');
  await settle();
  expect(server.rows('device').size).toBe(0);
  expect(server.rows('body_reading').get('one')).toMatchObject({
    device_id: null,
    fat_pct: null,
    muscle_kg: null,
    water_pct: null,
    visceral_fat: null,
  });
  expect(store.status(store.rows()[0])).toBe('synced');
});

it.each(['own', 'external', 'failed', 'conflict'])(
  'protects the open body_reading draft after a previous edit: %s',
  async (mode) => {
    const { server, sync, info, navigate, store } = setup();
    server.seed('device', gym);
    server.seed('body_reading', writeReading(reading));
    await store.reload();
    const id = (info.edit = 'one');
    await sync.pause('locked');
    await sync.enqueueSave('body_reading', id, 1, { notes: 'Primera' });
    if (mode === 'own') await sync.enqueueSave('body_reading', id, 1, { notes: 'Segunda' });
    await store.reload();
    const f = form();
    f.fill('#notes', 'Borrador');
    if (mode === 'failed') server.failNext('save', { code: '23514' });
    if (mode === 'conflict') server.touch('body_reading', id, { notes: 'Externa' });
    await sync.resume('locked');
    await sync.flush();
    if (mode === 'external') server.touch('body_reading', id, { notes: 'Externa' });
    await store.reload();
    f.fixture.detectChanges();
    const save = vi.spyOn(sync, 'enqueueSave');
    f.submit();
    await settle();
    await sync.flush();
    await settle();
    f.fixture.detectChanges();
    if (mode === 'own' || mode === 'external') {
      expect(save.mock.calls[0].slice(0, 4)).toEqual([
        'body_reading',
        id,
        mode === 'own' ? 3 : 2,
        { notes: 'Borrador' },
      ]);
      expect(server.rows('body_reading').get(id)?.['notes']).toBe(
        mode === 'own' ? 'Borrador' : 'Externa',
      );
      expect(await sync.conflicts()).toHaveLength(mode === 'own' ? 0 : 1);
      return;
    }
    expect(save).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(f.root.querySelector<HTMLTextAreaElement>('#notes')?.value).toBe('Borrador');
    expect(f.root.textContent).not.toContain('No se ha podido guardar');
    expect(f.root.textContent).toContain(
      mode === 'failed'
        ? 'El servidor no ha aceptado un cambio anterior de este registro. Vuelve a intentarlo desde Cuerpo antes de guardar este.'
        : 'Este registro tiene dos versiones. Elige una antes de guardar este cambio.',
    );
    if (mode === 'conflict')
      expect(f.root.querySelector('a[href="/sincronizacion/conflictos"]')).toBeTruthy();
    expect(f.root.querySelector<HTMLButtonElement>('[type=submit]')?.disabled).toBe(true);
    const dialog = f.root.querySelector('dialog')!;
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    const answer = (
      f.fixture.componentInstance as { canLeave(): Promise<boolean> | boolean }
    ).canLeave();
    expect(dialog.open).toBe(true);
    dialog.querySelector('button')!.click();
    expect(await answer).toBe(false);
  },
);
it('distinguishes a first read in progress from a read error and an offline result', async () => {
  const { store, server } = setup();
  const list = vi
    .spyOn(server, 'list')
    .mockResolvedValue({ ok: false, error: { httpStatus: 500, code: null } });
  const f = form();
  expect(f.root.textContent).toContain('Cargando tus registros');
  expect(f.root.textContent).not.toContain('comparar con el pesaje anterior');
  expect(f.root.textContent).not.toContain('comprobar la primera toma');
  await store.reload();
  f.fixture.detectChanges();
  expect(f.root.textContent).toContain('No se puede comparar con el pesaje anterior.');
  expect(f.root.textContent).toContain('No se puede comprobar la primera toma de ese día.');
  expect(f.root.textContent).not.toMatch(/Sin conexión|Hace falta conexión/);
  list.mockResolvedValue({ ok: false, error: { httpStatus: 0, code: null } });
  await store.reload();
  f.fixture.detectChanges();
  expect(f.root.textContent).toContain(
    'Sin conexión. No se puede comparar con el pesaje anterior.',
  );
  expect(f.root.textContent).toContain(
    'Hace falta conexión para comprobar la primera toma de ese día.',
  );
});
