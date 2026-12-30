import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../../core/auth/session.service';
import { RecordsService } from '../../core/sync/records.service';
import { SyncService, SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { Injection } from './injection';
import { PrescriptionForm } from './prescription';
import { TreatmentPage } from './treatment-page';
import { NOW, ZONE } from './treatment-store';
import { treatmentProviders, loaded, sampleRecord, settle } from './treatment-testing';
import { shift } from './dates';

const today = '2027-12-01';
const fields = {
  medication: 'Medicamento de ejemplo',
  doseMg: '1',
  intervalDays: '7',
  startsOn: today,
  endsOn: '',
  prescribedBy: '',
  notes: '',
};
function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ...treatmentProviders(),
      { provide: NOW, useValue: () => new Date(today + 'T12:00Z') },
      { provide: ZONE, useValue: () => 'UTC' },
    ],
  });
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  const sync = TestBed.inject(SyncService);
  const session = TestBed.inject(SessionService).state$ as BehaviorSubject<SessionState>;
  const reader = TestBed.inject(RecordsService);
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const info: { edit?: string; mode?: string; id?: string } = {};
  vi.spyOn(router, 'currentNavigation').mockReturnValue({ extras: { info } } as ReturnType<
    typeof router.currentNavigation
  >);
  return { server, sync, session, reader, navigate, info };
}
function render(component: typeof PrescriptionForm | typeof Injection | typeof TreatmentPage) {
  const fixture = TestBed.createComponent<PrescriptionForm | Injection | TreatmentPage>(component);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const fill = (selector: string, value: string) => {
    const field = root.querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const submit = () => root.querySelector('form')!.dispatchEvent(new Event('submit'));
  return { fixture, root, fill, submit };
}
it('keeps an offline chain on the device, then sends it exactly once in parent order', async () => {
  const { server, sync } = setup();
  server.tables.clear();
  const store = await loaded();
  expect(store.fromServer()).toBe(true);
  const list = vi
    .spyOn(server, 'list')
    .mockResolvedValue({ ok: false, error: { httpStatus: 0, code: null } });
  const insert = vi
    .spyOn(server, 'insert')
    .mockResolvedValue({ ok: false, error: { httpStatus: 0, code: null } });
  await store.preparePrescription(fields, { mode: 'create' }).save!();
  await settle();
  expect(store.known()).toBe(true);
  expect(store.problem()).toBe('offline');
  const rx = store.prescriptions()[0];
  await store.addDates(rx, [today, shift(today, 7)], 'generated')!();
  await settle();
  expect(store.records()).toEqual([]);
  const plan = store.plans[0];
  await store.injection({
    ...sampleRecord(today, 'UTC', 0),
    prescriptionId: rx.id,
    plannedDoseId: plan.id,
  })!();
  await settle();
  expect(store.status(store.records()[0])).toBe('on-device');
  expect(server.rows('administration').size).toBe(0);
  list.mockRestore();
  insert.mockRestore();
  window.dispatchEvent(new Event('online'));
  await settle();
  await sync.flush();
  await settle();
  expect(server.calls.filter((c) => c.call === 'insert').map((c) => c.table)).toEqual([
    'prescription',
    'planned_dose',
    'planned_dose',
    'administration',
  ]);
  expect(store.status(store.records()[0])).toBe('synced');
});
it('keeps a replacement draft and retries only the unfinished step with the same id and dependency', async () => {
  const { sync, server, info, navigate } = setup();
  info.mode = 'replace';
  info.id = 'sample';
  await loaded();
  const before = structuredClone(server.rows('administration'));
  const insert = vi.spyOn(sync, 'enqueueInsert').mockRejectedValueOnce(new Error());
  const save = vi.spyOn(sync, 'enqueueSave');
  const { root, fill, submit, fixture } = render(PrescriptionForm);
  fill('input', fields.medication);
  fill('[inputmode=decimal]', '1');
  fill('[inputmode=numeric]', '7');
  fill('[type=date]', today);
  root.querySelector<HTMLInputElement>('[type=radio]')!.click();
  submit();
  submit();
  fixture.detectChanges();
  expect(root.querySelector<HTMLButtonElement>('[type=submit]')!.disabled).toBe(true);
  await settle();
  fixture.detectChanges();
  expect(navigate).not.toHaveBeenCalled();
  expect(root.querySelector('input')?.value).toBe(fields.medication);
  expect(root.textContent).toContain('No se ha podido guardar en este dispositivo.');
  expect(save.mock.calls.map((c) => c[0])).toEqual([
    ...Array(5).fill('planned_dose'),
    'prescription',
  ]);
  const close = await save.mock.results.at(-1)!.value;
  submit();
  await settle();
  expect(insert.mock.calls[1]).toEqual(insert.mock.calls[0]);
  expect(insert.mock.calls[1][2]).toEqual({ dependsOn: [close] });
  expect(save).toHaveBeenCalledTimes(6);
  expect(server.rows('prescription').size).toBe(2);
  expect(server.rows('administration')).toEqual(before);
  expect(navigate).toHaveBeenCalledOnce();
});
it('uses the version at opening, sends only notes and shows a conflict without overwriting', async () => {
  const { server, info, sync } = setup();
  const store = await loaded();
  const id = (info.edit = store.records()[0].id);
  const { fill, submit } = render(Injection);
  fill('#notes', 'Ejemplo');
  server.touch('administration', id, { notes: 'Otro' });
  await store.reload();
  const save = vi.spyOn(sync, 'enqueueSave');
  submit();
  await settle();
  expect(save).toHaveBeenCalledWith('administration', id, 1, { notes: 'Ejemplo' });
  expect(server.rows('administration').get(id)?.['notes']).toBe('Otro');
  expect(store.status(store.records()[0])).toBe('conflict');
  expect(store.editable(store.records()[0])).toBe(false);
  expect(
    render(TreatmentPage).root.querySelector('app-save-status a[href="/sincronizacion/conflictos"]')
      ?.textContent,
  ).toContain('Dos versiones, elige una');
});
it('goes back without writing an unchanged injection, including its seconds', async () => {
  const { server, info, navigate, sync } = setup();
  const store = await loaded();
  const id = (info.edit = store.records()[0].id);
  server.touch('administration', id, { administered_at: '2027-11-08T09:10:23.123456+00:00' });
  await store.reload();
  const save = vi.spyOn(sync, 'enqueueSave');
  render(Injection).submit();
  await settle();
  expect(navigate).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});
it('stores one row on double submit and retries a rejected row from its notice', async () => {
  const { server, sync } = setup();
  server.tables.clear();
  const store = await loaded();
  server.failNext('insert', { code: '23514' });
  const { fill, submit } = render(PrescriptionForm);
  fill('input', fields.medication);
  fill('[inputmode=decimal]', '1');
  fill('[inputmode=numeric]', '7');
  fill('[type=date]', today);
  submit();
  submit();
  await settle();
  expect(await sync.localEntries('prescription')).toHaveLength(1);
  expect(store.status(store.prescriptions()[0])).toBe('failed');
  const { root } = render(TreatmentPage);
  expect(root.textContent).toContain(fields.medication);
  expect(root.textContent).not.toContain('Corregir');
  root.querySelector<HTMLButtonElement>('app-save-status button')!.click();
  await settle();
  expect(server.rows('prescription').size).toBe(1);
  expect(store.status(store.prescriptions()[0])).toBe('synced');
});
it.each(['offline', 'totp-expired'] as const)(
  'does not infer an empty treatment on first read: %s',
  async (problem) => {
    const { session, server } = setup();
    if (problem === 'offline')
      vi.spyOn(server, 'list').mockResolvedValue({
        ok: false,
        error: { httpStatus: 0, code: null },
      });
    else {
      await settle();
      session.next(problem);
    }
    const { root, fixture } = render(TreatmentPage);
    expect(root.querySelector('[role=status]')?.textContent).toContain('Cargando tus registros…');
    await settle();
    fixture.detectChanges();
    expect(root.textContent).not.toMatch(/Todavía no hay|Crear pauta|Nueva pauta|Corregir/);
    expect(root.textContent).toContain('Hace falta conexión');
    if (problem === 'totp-expired')
      expect(root.querySelector('a')?.getAttribute('href')).toBe('/acceso');
    else expect(root.textContent).toContain('Sin conexión.');
  },
);
it('discards all three results when the session ends during a read', async () => {
  const { reader, session } = setup();
  const store = await loaded();
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const load = reader.load.bind(reader);
  vi.spyOn(reader, 'load').mockImplementationOnce(async (table) => {
    const result = await load(table);
    await gate;
    return result;
  });
  const running = store.reload();
  await settle();
  session.next('signed-out');
  finish();
  await running;
  expect(store.known()).toBe(false);
  expect([...store.plans, ...store.records(), ...store.prescriptions()]).toEqual([]);
});
it('publishes atomically, joins reloads during 60 inserts and ignores stale results', async () => {
  const { reader, sync, server } = setup();
  const store = await loaded();
  await sync.pause('locked');
  const load = reader.load.bind(reader);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const spy = vi.spyOn(reader, 'load').mockImplementationOnce(async (table) => {
    const older = await load(table);
    await gate;
    return older;
  });
  const running = store.reload();
  await settle();
  server.touch('prescription', 'sample', { notes: 'Ejemplo' });
  const days = Array.from({ length: 60 }, (_, i) => shift(today, 40 + i));
  await store.addDates(store.prescriptions()[0], days, 'generated')!();
  expect(store.plans).toHaveLength(9);
  expect(spy).toHaveBeenCalledTimes(3);
  release();
  await running;
  expect(spy).toHaveBeenCalledTimes(6);
  expect(store.plans).toHaveLength(69);
  expect(store.prescriptions()[0].notes).toBe('Ejemplo');
});
it('surfaces an unmappable row and recovers on retry', async () => {
  const { server } = setup();
  server.seed('planned_dose', { id: 'invalid' });
  const store = await loaded();
  expect(store.problem()).toBe('error');
  expect(store.prescriptions()).toEqual([]);
  const { root } = render(TreatmentPage);
  server.rows('planned_dose').delete('invalid');
  root.querySelector<HTMLButtonElement>('app-treatment-status button')!.click();
  await settle();
  expect(store.known()).toBe(true);
});
it('bounds reloads when sixty dates are also confirmed immediately', async () => {
  const { reader, sync } = setup();
  const store = await loaded();
  const spy = vi.spyOn(reader, 'load');
  const days = Array.from({ length: 60 }, (_, i) => shift(today, 40 + i));
  await store.addDates(store.prescriptions()[0], days, 'generated')!();
  await sync.flush();
  await settle();
  expect(store.plans).toHaveLength(69);
  expect(spy.mock.calls.length).toBeLessThanOrEqual(9);
  expect(store.plans.every((plan) => store.status(plan) === 'synced')).toBe(true);
});

it('waits for the other tables after an exception and reloads in the foreground', async () => {
  const { reader } = setup();
  const store = await loaded();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const load = reader.load.bind(reader);
  vi.spyOn(reader, 'load')
    .mockRejectedValueOnce(new Error())
    .mockImplementationOnce(async (table) => {
      await gate;
      return load(table);
    });
  const running = store.reload();
  await settle();
  expect(store.problem()).toBeNull();
  release();
  await running;
  expect(store.problem()).toBe('error');
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(store.fromServer()).toBe(true);
});
it('resumes a date batch at the failed insert without duplicating dates', async () => {
  const { sync, server } = setup();
  const store = await loaded();
  const insert = sync.enqueueInsert.bind(sync);
  const spy = vi
    .spyOn(sync, 'enqueueInsert')
    .mockImplementationOnce(insert)
    .mockRejectedValueOnce(new Error());
  const days = [40, 47, 54].map((offset) => shift(today, offset));
  const save = store.addDates(store.prescriptions()[0], days, 'generated')!;
  await expect(save()).rejects.toThrow();
  await settle();
  expect(store.plans).toHaveLength(10);
  await save();
  await settle();
  expect(spy).toHaveBeenCalledTimes(4);
  expect(spy.mock.calls[1]).toEqual(spy.mock.calls[2]);
  expect(server.rows('planned_dose').size).toBe(12);
});

it.each(['own', 'external', 'failed', 'conflict'])(
  'protects the open administration draft after a previous edit: %s',
  async (mode) => {
    const { server, sync, info, navigate } = setup();
    const store = await loaded();
    const id = (info.edit = store.records()[0].id);
    await sync.pause('locked');
    await sync.enqueueSave('administration', id, 1, { notes: 'Primera' });
    if (mode === 'own') await sync.enqueueSave('administration', id, 1, { notes: 'Segunda' });
    await store.reload();
    const f = render(Injection);
    f.fill('#notes', 'Borrador');
    if (mode === 'failed') server.failNext('save', { code: '23514' });
    if (mode === 'conflict') server.touch('administration', id, { notes: 'Externa' });
    await sync.resume('locked');
    await sync.flush();
    if (mode === 'external') server.touch('administration', id, { notes: 'Externa' });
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
        'administration',
        id,
        mode === 'own' ? 3 : 2,
        { notes: 'Borrador' },
      ]);
      expect(server.rows('administration').get(id)?.['notes']).toBe(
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
        ? 'El servidor no ha aceptado un cambio anterior de este registro. Vuelve a intentarlo desde Tratamiento antes de guardar este.'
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
it('advances the closing prescription and each cancelled date only through own confirmations', async () => {
  const { server, sync, info } = setup();
  const store = await loaded();
  const plan = store.plans.at(-1)!;
  info.mode = 'replace';
  info.id = 'sample';
  await sync.pause('locked');
  await sync.enqueueSave('prescription', 'sample', 1, { notes: 'Cambio' });
  await sync.enqueueSave('planned_dose', plan.id, 1, { notes: 'Cambio' });
  await store.reload();
  const f = render(PrescriptionForm);
  f.fill('input', fields.medication);
  f.fill('[inputmode=decimal]', '1');
  f.fill('[inputmode=numeric]', '7');
  f.fill('[type=date]', today);
  f.root.querySelector<HTMLInputElement>('[type=radio]')!.click();
  await sync.resume('locked');
  await sync.flush();
  const other = store.plans.at(-2)!;
  server.touch('planned_dose', other.id, { notes: 'Externa' });
  await store.reload();
  const save = vi.spyOn(sync, 'enqueueSave');
  f.submit();
  await settle();
  await sync.flush();
  expect(save).toHaveBeenCalledWith('prescription', 'sample', 2, { ends_on: shift(today, -1) });
  expect(save).toHaveBeenCalledWith('planned_dose', plan.id, 2, { status: 'cancelled' });
  expect(save).toHaveBeenCalledWith('planned_dose', other.id, 1, { status: 'cancelled' });
  expect((await sync.conflicts()).map((c) => c.rowId)).toEqual([other.id]);
  expect(server.rows('planned_dose').get(other.id)?.['status']).toBe('planned');
});
