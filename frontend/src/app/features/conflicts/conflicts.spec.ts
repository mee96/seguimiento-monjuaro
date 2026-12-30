import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../../core/auth/session.service';
import { SyncService, SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { SyncError } from '../../core/sync/sync-types';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { loaded, settle, treatmentProviders } from '../treatment/treatment-testing';
import { TreatmentPage } from '../treatment/treatment-page';
import { Conflicts } from './conflicts';

const keep = 'Quedarme con lo del servidor';
const mine = 'Quedarme con mi cambio';
const drop = 'Descartar mi cambio';
const stale = 'El registro ha vuelto a cambiar. Revisa las dos versiones otra vez.';
const discard = 'Descartar este cambio';
async function setup() {
  TestBed.configureTestingModule({ providers: [provideRouter([]), ...treatmentProviders()] });
  const sync = TestBed.inject(SyncService);
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  const store = await loaded();
  async function conflict() {
    server.touch('prescription', 'sample', { notes: 'Otra nota', prescribed_by: 'Ejemplo' });
    const op = await sync.enqueueSave('prescription', 'sample', 1, { notes: 'Mi nota' });
    await sync.flush();
    return op;
  }
  async function otherTab() {
    const other = TestBed.runInInjectionContext(() => new SyncService());
    await settle();
    return other;
  }
  return { sync, server, store, conflict, otherTab };
}
async function render(component: typeof Conflicts | typeof TreatmentPage = Conflicts) {
  const fixture = TestBed.createComponent<Conflicts | TreatmentPage>(component);
  const root = fixture.nativeElement as HTMLElement;
  fixture.detectChanges();
  const dialog = root.querySelector('dialog')!;
  dialog.showModal = () => {
    dialog.open = true;
    dialog.querySelector('button')!.focus();
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const update = async () => {
    await settle();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
  };
  await update();
  const button = (name: string) =>
    Array.from((dialog.open ? dialog : root).querySelectorAll('button')).find(
      (b) => b.textContent.trim() === name,
    )!;
  const click = async (name: string) => {
    button(name).click();
    await update();
  };
  return { root, dialog, click, button, update };
}
it('offers only the choices for each conflict in creation order and isolates invalid values', async () => {
  const { server, sync, conflict, store } = await setup();
  await conflict();
  const id = store.records()[0].id;
  server.touch('administration', id, { site: 'unknown', administered_tz: 'Pacific/Auckland' });
  await sync.enqueueDelete('administration', id, 1);
  await sync.enqueueSave('body_reading', 'missing', 2, { weight_kg: 70.25 });
  server.seed('prescription', { ...server.rows('prescription').get('sample'), id: 'second' });
  const plan = { ...server.rows('planned_dose').get('p0'), prescription_id: 'second' };
  server.seed('planned_dose', { ...plan, id: 'existing' });
  await sync.enqueueInsert('planned_dose', { ...plan, id: 'copy' });
  await sync.enqueueSave('profile', 'profile', 1, { notes: 'Privado' });
  await sync.flush();
  const { root } = await render();
  const cards = [...root.querySelectorAll('article')];
  expect(
    cards.map((card) => [...card.querySelectorAll('button')].map((b) => b.textContent.trim())),
  ).toEqual([[mine, keep], ['Borrarlo', 'Conservarlo'], [drop], [keep], []]);
  expect(cards[0].textContent).toContain(
    'Si eliges tu cambio, solo se modifican los campos marcados.',
  );
  expect(cards[0].querySelectorAll('dt strong')).toHaveLength(2);
  expect(cards[0].textContent?.match(/Medicamento de ejemplo/g)).toHaveLength(2);
  expect(cards[1].textContent).toContain('No se puede mostrar este dato.');
  expect(cards[1].textContent).toContain('Pacific/Auckland');
  expect(cards[1].textContent).toContain('1 mg');
  expect(cards[2].textContent).toContain('70,25 kg');
  expect(cards[4].textContent).toContain('Este registro todavía no se puede revisar aquí.');
  expect(root.textContent).not.toContain('Privado');
});
it('keeps only the patch on the new base once and waits for confirmation', async () => {
  const { server, sync, conflict } = await setup();
  await conflict();
  await sync.pause('locked');
  const { root, button, update } = await render();
  const resolve = vi.spyOn(sync, 'resolveKeepMine');
  const save = vi.spyOn(server, 'save');
  button(mine).click();
  button(mine).click();
  await update();
  expect(resolve).toHaveBeenCalledOnce();
  expect(root.textContent).toContain('Guardado en este dispositivo. Pendiente de enviar.');
  expect((await sync.localEntries('prescription'))[0]).toMatchObject({
    baseVersion: 2,
    state: 'pending',
    payload: { notes: 'Mi nota' },
  });
  await sync.resume('locked');
  await sync.flush();
  await update();
  expect(save).toHaveBeenCalledWith('prescription', 'sample', 2, expect.any(String), {
    notes: 'Mi nota',
  });
  expect(server.rows('prescription').get('sample')).toMatchObject({
    version: 3,
    notes: 'Mi nota',
    prescribed_by: 'Ejemplo',
  });
  expect(root.textContent).not.toContain('Pendiente de enviar');
});
it('keeps the local change until confirmation and never writes to the server on discard', async () => {
  const { server, sync, conflict } = await setup();
  await conflict();
  const before = structuredClone(server.rows('prescription'));
  const { click, dialog, root } = await render();
  await click(keep);
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain(
    'Tu cambio se borrará de este dispositivo y no se podrá recuperar.',
  );
  await click('Volver');
  expect(await sync.conflicts()).toHaveLength(1);
  await click(keep);
  await click(drop);
  expect(await sync.pendingSummary()).toEqual([]);
  expect(server.rows('prescription')).toEqual(before);
  expect(root.textContent).toContain('No hay ningún registro con dos versiones.');
});
it.each(['before', 'during'] as const)('rejects a stale revision %s the dialog', async (when) => {
  const { server, sync, conflict, otherTab } = await setup();
  const op = await conflict();
  const { root, click, dialog, update } = await render();
  if (when === 'during') await click(keep);
  server.touch('prescription', 'sample', { notes: 'Tercera' });
  const other = await otherTab();
  await other.resolveKeepMine(op, (await other.conflicts())[0].rev);
  await other.flush();
  other.ngOnDestroy();
  if (when === 'during') {
    await sync.flush();
    await update();
    expect(dialog.open).toBe(false);
  } else await click(mine);
  expect(root.textContent).toContain(stale);
  expect(root.textContent).toContain('Tercera');
  expect(root.textContent).toContain('Mi nota');
  expect(server.rows('prescription').get('sample')?.['version']).toBe(3);
});
it.each(['conflict-changed', 'read-error'])('handles a simulated keep-server %s', async (code) => {
  const { sync, conflict } = await setup();
  await conflict();
  const { click, dialog, root } = await render();
  const [shown] = await sync.conflicts();
  await click(keep);
  const resolve = vi.spyOn(sync, 'resolveKeepServer').mockImplementationOnce(async () => {
    if (code === 'read-error') throw new Error();
    vi.spyOn(sync, 'conflicts').mockResolvedValue([
      {
        ...shown,
        rev: shown.rev + 1,
        server: { ...shown.server, notes: 'Nueva versión', version: 3 },
      },
    ]);
    throw new SyncError('conflict-changed');
  });
  await click(drop);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(shown.opId, shown.rev);
  expect(dialog.open).toBe(false);
  expect(root.textContent).toContain(
    code === 'read-error' ? 'No se ha podido aplicar tu elección. Vuelve a intentarlo.' : stale,
  );
  expect(root.textContent).toContain(code === 'read-error' ? 'Otra nota' : 'Nueva versión');
  expect(root.textContent).toContain('Mi nota');
});
it('reloads a choice that is no longer a conflict without repeating it', async () => {
  const { sync, conflict, otherTab } = await setup();
  await conflict();
  const { root, click } = await render();
  const other = await otherTab();
  await other.pause('locked');
  const [shown] = await other.conflicts();
  await other.resolveKeepMine(shown.opId, shown.rev);
  const resolve = vi.spyOn(sync, 'resolveKeepMine');
  await click(mine);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(shown.opId, shown.rev);
  expect(root.textContent).toContain('Este registro ya estaba resuelto.');
  expect(root.textContent).toContain('No hay ningún registro con dos versiones.');
  other.ngOnDestroy();
});
it('refreshes after another tab resolves a conflict and leaves unrelated dialogs open', async () => {
  const { sync, conflict, otherTab } = await setup();
  await conflict();
  const { click, dialog, root, update } = await render();
  await click(keep);
  await sync.enqueueSave('body_reading', 'missing', 1, { notes: 'Otra' });
  await sync.flush();
  await update();
  expect(dialog.open).toBe(true);
  const other = await otherTab();
  const [c] = await other.conflicts();
  await other.resolveKeepServer(c.opId, c.rev);
  other.ngOnDestroy();
  await sync.flush();
  await update();
  expect(dialog.open).toBe(false);
  expect(root.textContent).toContain('Este registro ya estaba resuelto.');
  expect(root.querySelectorAll('article')).toHaveLength(1);
});
it('clears values and closes the open question on sign-out', async () => {
  const { conflict } = await setup();
  await conflict();
  const { root, click, dialog, update } = await render();
  await click(keep);
  (TestBed.inject(SessionService).state$ as BehaviorSubject<SessionState>).next('signed-out');
  await update();
  expect(dialog.open).toBe(false);
  expect(root.querySelectorAll('article')).toHaveLength(0);
  expect(root.textContent).not.toContain('Mi nota');
  expect(root.textContent).toContain('Cargando…');
});
it.each(['insert', 'save', 'dependent', 'stale'] as const)(
  'discards only the rejected revision: %s',
  async (mode) => {
    const { server, store, sync, otherTab } = await setup();
    server.failNext(mode === 'insert' ? 'insert' : 'save', { code: '23514' });
    if (mode === 'insert') {
      const row = server.rows('prescription').get('sample')!;
      server.tables.clear();
      await sync.enqueueInsert('prescription', { ...row, id: 'new' });
    } else await sync.enqueueSave('prescription', 'sample', 1, { notes: 'Corrección' });
    await sync.flush();
    const [entry] = await sync.pendingSummary();
    if (mode === 'dependent')
      await sync.enqueueInsert(
        'planned_dose',
        { id: 'child', prescription_id: 'sample', planned_on: '2032-01-03' },
        { dependsOn: [entry.opId] },
      );
    await store.reload();
    const { click, root, dialog } = await render(TreatmentPage);
    await click(discard);
    expect(dialog.textContent).toContain(
      mode === 'insert' ? 'Este registro no está en el servidor.' : 'Se perderá tu corrección.',
    );
    await click('Volver');
    expect((await sync.pendingSummary())[0]).toEqual(entry);
    await click(discard);
    if (mode === 'stale') {
      const other = await otherTab();
      await other.discardFailed(entry.opId, entry.rev);
      other.ngOnDestroy();
    }
    await click(discard);
    if (mode === 'dependent') {
      expect(root.textContent).toContain(
        'Hay otros cambios que dependen de este. Descarta o corrige antes esos cambios.',
      );
      expect(await sync.pendingSummary()).toHaveLength(2);
    } else {
      if (mode === 'stale')
        expect(root.textContent).toContain(
          'Este cambio ya no está como lo viste. Revísalo otra vez.',
        );
      expect(await sync.pendingSummary()).toEqual([]);
      if (mode === 'insert') expect(store.prescriptions()).toEqual([]);
      else expect(store.prescriptions()[0].notes).toBe('');
    }
  },
);

it('rechecks a server-only edit made during confirmation and keeps the local patch', async () => {
  const { server, sync, conflict } = await setup();
  const opId = await conflict();
  const { root, click, dialog } = await render();
  const [shown] = await sync.conflicts();
  await click(keep);
  expect(dialog.open).toBe(true);
  server.touch('prescription', 'sample', {
    notes: 'Tercera versión',
    prescribed_by: 'Nueva indicación',
  });
  expect(await sync.conflicts()).toEqual([shown]);
  await click(drop);
  expect(dialog.open).toBe(false);
  expect(root.textContent).toContain(stale);
  const blocks = root.querySelectorAll('article section');
  expect(blocks[0].textContent).toContain('Mi nota');
  expect(blocks[1].textContent).toContain('Tercera versión');
  for (const block of blocks) expect(block.textContent).toContain('Nueva indicación');
  expect(root.textContent).not.toContain('Otra nota');
  expect(await sync.pendingSummary()).toHaveLength(1);
  const [updated] = await sync.conflicts();
  expect(updated.rev).toBeGreaterThan(shown.rev);
  expect(updated).toMatchObject({
    opId,
    local: { notes: 'Mi nota' },
    server: { version: 3, notes: 'Tercera versión' },
  });
  expect(server.rows('prescription').get('sample')).toEqual(updated.server);
});

it('preserves both versions and the same revision when the recheck is offline', async () => {
  const { server, sync, conflict } = await setup();
  await conflict();
  const { root, click, dialog } = await render();
  const before = await sync.conflicts();
  await click(keep);
  server.failNext('readById', { httpStatus: 0 });
  await click(drop);
  expect(dialog.open).toBe(false);
  expect(root.textContent).toContain(
    'No se ha podido comprobar la versión del servidor. Inténtalo cuando tengas conexión.',
  );
  expect(root.textContent).toContain('Mi nota');
  expect(root.textContent).toContain('Otra nota');
  expect(await sync.conflicts()).toEqual(before);
  expect(server.rows('prescription').get('sample')).toEqual(before[0].server);
  await click(keep);
  await click(drop);
  expect(await sync.pendingSummary()).toEqual([]);
});

it('keeps a duplicate visible when the matching server row disappears', async () => {
  const { server, sync } = await setup();
  const original = server.rows('planned_dose').get('p0')!;
  await sync.enqueueInsert('planned_dose', { ...original, id: 'copy', notes: 'Fecha local' });
  await sync.flush();
  const { root, click } = await render();
  await click(keep);
  server.rows('planned_dose').delete('p0');
  await click(drop);
  expect(await sync.conflicts()).toMatchObject([
    { type: 'duplicate', server: null, local: { notes: 'Fecha local' } },
  ]);
  expect(root.textContent).toContain(stale);
  expect(root.textContent).toContain('Fecha local');
  expect(root.textContent).toContain('Ya no hay otro registro igual en el servidor.');
  expect(root.querySelector('article button')?.textContent.trim()).toBe(keep);
});

it('explains duplicate days, sections and symptoms using the diary labels', async () => {
  const { server, sync } = await setup();
  server.seed('diary_day', {
    id: 'first',
    local_date: '2027-10-31',
    water_ml: 876,
    appetite_change: 'more',
  });
  server.seed('diary_section', {
    id: 'section',
    day_id: 'first',
    section: 'pain',
    state: 'recorded',
    section_notes: 'Reservado',
  });
  server.seed('diary_symptom', {
    id: 'symptom',
    day_id: 'first',
    category: 'pain',
    kind: 'headache',
    intensity: 3,
  });
  await sync.enqueueInsert('diary_section', {
    id: 'copy-section',
    day_id: 'first',
    section: 'pain',
    state: 'no_symptoms',
  });
  await sync.enqueueInsert('diary_symptom', {
    id: 'copy-symptom',
    day_id: 'first',
    category: 'pain',
    kind: 'headache',
    intensity: 1,
  });
  await sync.enqueueInsert('diary_day', {
    id: 'copy-day',
    local_date: '2027-10-31',
    appetite_change: 'less',
  });
  await sync.flush();
  const { root } = await render();
  const cards = [...root.querySelectorAll('article')];
  expect(cards).toHaveLength(3);
  for (const card of cards) {
    expect(card.textContent).toContain('31 de octubre de 2027');
    expect(card.textContent).toContain(keep);
    expect(card.textContent).not.toContain('Reservado');
    expect(card.textContent).not.toContain('876');
  }
  expect(cards[0].textContent).toContain('Dolor');
  expect(cards[0].textContent).toContain('Sin síntomas');
  expect(cards[1].textContent).toContain('Cabeza');
  expect(cards[1].textContent).toContain('Leve');
  expect(cards[1].textContent).toContain('Intensa');
  expect(cards[2].textContent).toContain('Cambio de apetito');
  expect(cards[2].textContent).toContain('Menos');
  expect(cards[2].textContent).toContain('Más');
});
