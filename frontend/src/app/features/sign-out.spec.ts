import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../core/auth/session.service';
import { memoryOutboxFactory, MemoryOutboxStore } from '../core/sync/outbox-store';
import {
  OUTBOX_STORE_FACTORY,
  SyncService,
  SYNC_TRANSPORT,
  SYNC_NOW,
} from '../core/sync/sync.service';
import { FakeServer } from '../core/sync/testing/fake-server';
import { settle, treatmentProviders } from './treatment/treatment-testing';
import { SignOut, SignOutNotice } from './sign-out';

const stay = 'Seguir con la sesión abierta';
const remove = 'Borrar los cambios y cerrar sesión';
const secret = 'texto privado de prueba';
async function setup() {
  let now = new Date(2027, 0, 12, 21, 40).getTime();
  const outbox = memoryOutboxFactory();
  const openStore = vi.fn(outbox.factory);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ...treatmentProviders(),
      { provide: OUTBOX_STORE_FACTORY, useValue: openStore },
      { provide: SYNC_NOW, useValue: () => now },
    ],
  });
  const session = TestBed.inject(SessionService);
  const local = vi.fn(async () => ({ serverSignedOut: true }));
  session.signOutLocal = local;
  const sync = TestBed.inject(SyncService);
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  const fixture = TestBed.createComponent(SignOut);
  const root = fixture.nativeElement as HTMLElement;
  fixture.detectChanges();
  const dialog = root.querySelector('dialog')!;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  async function update() {
    await settle();
    fixture.detectChanges();
  }
  await update();
  const begin = vi.spyOn(sync, 'beginSignOut');
  const finish = vi.spyOn(sync, 'finishSignOut');
  const cancel = vi.spyOn(sync, 'cancelSignOut');
  const flush = vi.spyOn(sync, 'flush');
  function button(label: string) {
    return Array.from(root.querySelectorAll('button')).find((b) => b.textContent.trim() === label)!;
  }
  async function click(label = '') {
    const b = button(label);
    b.click();
    b.click();
    await update();
  }
  function type(value: string) {
    const field = dialog.querySelector('input')!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
  async function add(target = sync) {
    await target.enqueueInsert('body_reading', { id: crypto.randomUUID(), notes: secret });
    await target.flush();
  }
  async function pending(target = sync) {
    server.failNext('insert', { httpStatus: 0 });
    await add(target);
  }
  async function confirm() {
    await click(remove);
    type('  bOrRaR ');
    await click(remove);
  }
  return {
    sync,
    openStore,
    outbox,
    server,
    session,
    fixture,
    root,
    dialog,
    begin,
    finish,
    cancel,
    flush,
    local,
    button,
    click,
    type,
    add,
    pending,
    confirm,
    advance: () => (now += 3600000),
  };
}

it.each([true, false])(
  'finishes an empty queue before local sign-out (online %s)',
  async (online) => {
    const { click, begin, finish, local, dialog, flush } = await setup();
    local.mockResolvedValue({ serverSignedOut: online });
    await click();
    expect(begin).toHaveBeenCalledTimes(1);
    expect(flush).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: false });
    expect(local).toHaveBeenCalledTimes(1);
    expect(begin).toHaveBeenCalledBefore(finish);
    expect(finish).toHaveBeenCalledBefore(local);
    expect(dialog.open).toBe(false);
    expect(TestBed.inject(SignOutNotice).offline()).toBe(!online);
  },
);

it('only clears local credentials without a signed-in user', async () => {
  const { session, click, local, begin } = await setup();
  (session.state$ as BehaviorSubject<SessionState>).next('signed-out');
  await click();
  expect(begin).not.toHaveBeenCalled();
  expect(local).toHaveBeenCalledTimes(1);
});

it('sends a due change before taking the final list', async () => {
  const { pending, click, advance, flush, begin, finish, dialog, server } = await setup();
  await pending();
  advance();
  flush.mockClear();
  await click();
  expect(flush).toHaveBeenCalledBefore(begin);
  expect(server.rows('body_reading').size).toBe(1);
  expect(dialog.open).toBe(false);
  expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: false });
});

it('starts the final check after ten seconds even with a send in flight', async () => {
  const { pending, advance, server, button, fixture, begin, finish, root } = await setup();
  await pending();
  advance();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const insert = server.insert.bind(server);
  vi.spyOn(server, 'insert').mockImplementationOnce(async (table, row) => {
    await gate;
    return insert(table, row);
  });
  vi.useFakeTimers();
  try {
    button('').click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Cerrando sesión…');
    await vi.advanceTimersByTimeAsync(9999);
    expect(begin).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();
  } finally {
    release();
    vi.useRealTimers();
  }
  await settle();
  expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: false });
});

it.each(['stay', 'escape', 'destroy'])('releases the queue on %s', async (mode) => {
  const { pending, click, dialog, cancel, finish, local, fixture, add } = await setup();
  await pending();
  await click();
  expect(dialog.querySelector('h2')).toBe(document.activeElement);
  expect(dialog.textContent).toContain('Hay 1 cambio sin enviar');
  expect(dialog.textContent).toMatch(/12 de enero.*21:40/);
  expect(dialog.textContent).toContain('Pendiente de enviar');
  expect(dialog.textContent).not.toContain('Elegir versión');
  expect(dialog.querySelector('button')!.textContent.trim()).toBe(stay);
  if (mode === 'stay') await click(stay);
  else if (mode === 'escape') dialog.dispatchEvent(new Event('cancel'));
  else fixture.destroy();
  await settle();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(finish).not.toHaveBeenCalled();
  expect(local).not.toHaveBeenCalled();
  await add();
});

it('releases before retry and reviews the final list again', async () => {
  const { pending, click, flush, cancel, begin, finish, advance } = await setup();
  await pending();
  await click();
  flush.mockClear();
  advance();
  await click('Reintentar el envío');
  expect(cancel).toHaveBeenCalledBefore(flush);
  expect(flush).toHaveBeenCalledTimes(1);
  expect(begin).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: false });
});

it('shows rejected and conflicting entries without values and releases before navigation', async () => {
  const { sync, server, add, root, click, cancel, finish } = await setup();
  server.failNext('insert', { httpStatus: 400, code: '23514' });
  await add();
  server.touch('prescription', 'sample', { notes: 'nota remota' });
  await sync.enqueueSave('prescription', 'sample', 1, { notes: secret });
  await sync.flush();
  const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  await click();
  expect(root.textContent).toContain('Hay 2 cambios sin enviar');
  expect(root.textContent).toContain('El servidor no lo ha aceptado');
  expect(root.textContent).toContain('Dos versiones, elige una');
  expect(root.innerHTML).not.toMatch(/texto privado|nota remota|23514|sample/);
  await click('Elegir versión');
  expect(cancel).toHaveBeenCalledBefore(go);
  expect(go).toHaveBeenCalledExactlyOnceWith('/sincronizacion/conflictos');
  expect(finish).not.toHaveBeenCalled();
  await add();
});

it('includes a write from another tab and only discards after the typed confirmation', async () => {
  const { pending, click, begin, finish, local, dialog, button, type, sync } = await setup();
  const other = TestBed.runInInjectionContext(() => new SyncService());
  try {
    await settle();
    await pending(other);
    expect(sync.state().pending).toBe(0);
    await click();
    const list = dialog.querySelector('ul')!.textContent;
    expect(list).toContain('Registro corporal');
    await click(remove);
    expect(dialog.querySelector('ul')!.textContent).toBe(list);
    for (const word of ['', 'borrar!', 'BOR RAR']) {
      type(word);
      expect(button(remove).disabled).toBe(true);
      await click(remove);
      expect(finish).not.toHaveBeenCalled();
    }
    type('  BoRRar ');
    await click(remove);
    expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: true });
    expect(begin).toHaveBeenCalledBefore(finish);
    expect(finish).toHaveBeenCalledBefore(local);
    expect(local).toHaveBeenCalledTimes(1);
    expect(await sync.pendingSummary()).toEqual([]);
  } finally {
    other.ngOnDestroy();
  }
});

it('requires a new review after losing the sign-out hold', async () => {
  const { pending, click, sync, confirm, dialog, begin, local, button, add } = await setup();
  await pending();
  await click();
  await sync.cancelSignOut();
  await pending();
  await confirm();
  expect(begin).toHaveBeenCalledTimes(2);
  expect(dialog.textContent).toContain('La lista ha cambiado. Revísala otra vez.');
  expect(dialog.querySelectorAll('li')).toHaveLength(2);
  expect(local).not.toHaveBeenCalled();
  await click(remove);
  expect(button(remove).disabled).toBe(true);
  await click(stay);
  await add();
});

it('reopens the same pending queue on retry after an IndexedDB opening failure', async () => {
  const { session, pending, openStore, begin, click, cancel, local, root, finish, dialog, sync } =
    await setup();
  await pending();
  const before = await sync.pendingSummary();
  const state = session.state$ as BehaviorSubject<SessionState>;
  state.next('signed-out');
  await settle();
  // Sign-out joins the opening that is already in progress for this session.
  let rejectOpen!: (error: DOMException) => void;
  openStore
    .mockClear()
    .mockImplementationOnce(() => new Promise((_, reject) => (rejectOpen = reject)));
  state.next('ready');
  await settle();
  const attempt = click();
  expect(begin).toHaveBeenCalledTimes(1);
  rejectOpen(new DOMException(secret, 'UnknownError'));
  await attempt;
  expect(root.textContent).toContain('No se ha podido comprobar si quedan cambios sin enviar.');
  expect(root.textContent).not.toContain(secret);
  expect(local).not.toHaveBeenCalled();
  expect(openStore).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
  await click('Reintentar');
  expect(openStore).toHaveBeenCalledTimes(2);
  expect(begin).toHaveBeenCalledTimes(2);
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain('Hay 1 cambio sin enviar');
  expect(dialog.textContent).toContain('Registro corporal');
  expect(await sync.pendingSummary()).toEqual(before);
  await click(stay);
  expect(cancel).toHaveBeenCalledTimes(1);
  await pending();
  expect(await sync.pendingSummary()).toHaveLength(2);
  expect(finish).not.toHaveBeenCalled();
  expect(local).not.toHaveBeenCalled();
});

it('can save after an opening failure and finish a retry once the queue is empty', async () => {
  const { session, openStore, click, add, begin, finish, local, sync } = await setup();
  const state = session.state$ as BehaviorSubject<SessionState>;
  state.next('signed-out');
  await settle();
  // Both the automatic opening and the first check fail while storage is unavailable.
  const unavailable = new DOMException(secret, 'UnknownError');
  openStore.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable);
  state.next('ready');
  await settle();
  await click();
  expect(local).not.toHaveBeenCalled();
  await add();
  expect(sync.state().complete).toBe(true);
  await click('Reintentar');
  expect(begin).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: false });
  expect(local).toHaveBeenCalledTimes(1);
});

it('keeps a persistent IndexedDB failure private on each retry', async () => {
  const { session, openStore, click, local, root } = await setup();
  const state = session.state$ as BehaviorSubject<SessionState>;
  state.next('signed-out');
  await settle();
  openStore.mockClear().mockRejectedValue(new DOMException(secret, 'UnknownError'));
  state.next('ready');
  await settle();
  await click();
  await click('Reintentar');
  expect(openStore).toHaveBeenCalledTimes(3);
  expect(root.textContent).toContain('No se ha podido comprobar si quedan cambios sin enviar.');
  expect(root.textContent).not.toContain(secret);
  await click(stay);
  expect(root.querySelector('[role=alert]')).toBeNull();
  expect(local).not.toHaveBeenCalled();
});

it('dismisses the dialog without an opening error if the session has ended', async () => {
  const { session, click, pending, dialog, root, local } = await setup();
  await pending();
  await click();
  expect(dialog.open).toBe(true);
  (session.state$ as BehaviorSubject<SessionState>).next('signed-out');
  await click(stay);
  expect(dialog.open).toBe(false);
  expect(root.querySelector('[role=alert]')).toBeNull();
  expect(local).not.toHaveBeenCalled();
});

it('releases a real hold after a failed final read', async () => {
  const { click, local, add, root } = await setup();
  vi.spyOn(MemoryOutboxStore.prototype, 'list').mockRejectedValueOnce(new Error(secret));
  await click();
  expect(root.textContent).toContain('No se ha podido comprobar');
  expect(local).not.toHaveBeenCalled();
  await click(stay);
  await add();
});

it('keeps the stored changes and accepts new saves when the delete transaction fails', async () => {
  const { pending, click, confirm, finish, local, root, sync, outbox, openStore } = await setup();
  await pending();
  const store = await openStore.mock.results[0].value;
  const before = await store.list();
  await click();
  vi.spyOn(store, 'clearForSignOut').mockRejectedValueOnce(new DOMException(secret, 'AbortError'));
  await confirm();
  expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: true });
  expect(root.textContent).not.toContain(secret);
  expect(root.textContent).toContain(
    'No se han podido borrar los cambios. La sesión sigue abierta.',
  );
  expect(await sync.pendingSummary()).toHaveLength(1);
  expect(await store.list()).toEqual(before);
  expect(local).not.toHaveBeenCalled();
  await pending();
  expect(outbox.data.get(sync.userId!)?.rows.size).toBe(2);
});

it('only retries local sign-out after deletion', async () => {
  const { pending, click, confirm, begin, finish, local, root, cancel } = await setup();
  await pending();
  await click();
  local.mockRejectedValueOnce(new Error(secret));
  await confirm();
  expect(root.textContent).toContain(
    'Los cambios se han borrado, pero no se ha podido cerrar la sesión.',
  );
  expect(cancel).toHaveBeenCalledTimes(1);
  await click('Reintentar');
  expect(begin).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledTimes(1);
  expect(local).toHaveBeenCalledTimes(2);
});

it('reviews a new pending save after deletion and a failed local sign-out', async () => {
  const { pending, click, confirm, local, dialog, finish } = await setup();
  local.mockRejectedValueOnce(new Error(secret));
  await pending();
  await click();
  await confirm();
  await pending();
  await click('Reintentar');
  expect(dialog.open).toBe(true);
  expect(dialog.querySelector('input')).toBeNull();
  expect(local).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledTimes(1);
  await click(stay);
});

it.each([true, false])('can save again when local sign-out fails (discard %s)', async (discard) => {
  const { pending, click, confirm, local, add } = await setup();
  local.mockRejectedValueOnce(new Error(secret));
  if (discard) await pending();
  await click();
  if (discard) await confirm();
  await add();
});
