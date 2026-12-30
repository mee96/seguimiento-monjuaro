import { OUTBOX_STORE_FACTORY, SyncService, SYNC_TRANSPORT } from './core/sync/sync.service';
import { MemoryOutboxStore } from './core/sync/outbox-store';
import { FakeServer } from './core/sync/testing/fake-server';
import { seedMeasurements } from './features/body/measurement-testing';
import { seedWeights } from './features/body/weight-testing';
import { local } from './shared/dates';
import { NOW, ZONE } from './shared/clock';
import { transportProviders, settle } from './features/treatment/treatment-testing';
import { storeFakeSession } from './core/auth/testing/fake-supabase';
import { SwUpdate, VersionEvent, UnrecoverableStateEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { AppUpdates } from './app-updates';
import { MeasurementStore } from './features/body/measurement-store';
import { AuthFailure, AuthFailureKind } from './core/auth/auth-failure';
import { NOW_SECONDS, SessionService } from './core/auth/session.service';
import { fakeSupabase, FakeAuthState } from './core/auth/testing/fake-supabase';
import { MemoryStore, SESSION_STORE } from './core/supabase/session-storage';
import { SUPABASE_CLIENT } from './core/supabase/supabase-client';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';

const pages = [
  ['/', 'Inicio'],
  ['/diario', 'Diario'],
  ['/registrar', 'Registrar'],
  ['/cuerpo', 'Cuerpo'],
  ['/tratamiento', 'Tratamiento'],
];

const now = 1_800_000_000;
const ready: Partial<FakeAuthState> = {
  hasSession: true,
  level: 'aal2',
  methods: [{ method: 'totp', timestamp: now }],
};
const needs: Partial<FakeAuthState> = { hasSession: true, level: 'aal1' };
const expired = { ...ready, methods: [{ method: 'totp', timestamp: 1 }] };
const one = [{ id: 'one', friendly_name: 'Móvil principal' }];
const two = [...one, { id: 'two' }];

function setup(initial: Partial<FakeAuthState> = {}, loading = false) {
  const store = new MemoryStore();
  if (initial.hasSession)
    storeFakeSession(store, { aal: initial.level ?? 'aal1', amr: initial.methods ?? [] });
  const fake = fakeSupabase(store, initial);
  let finishLoading: (() => void) | undefined;
  if (loading) {
    const read = fake.client.auth.getSession.bind(fake.client.auth);
    vi.spyOn(fake.client.auth, 'getSession').mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishLoading = resolve));
      return read();
    });
  }
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes),
      ...transportProviders(),
      { provide: SUPABASE_CLIENT, useValue: () => Promise.resolve(fake.client) },
      { provide: SESSION_STORE, useValue: store },
      { provide: NOW_SECONDS, useValue: () => now },
    ],
  });
  const zone = TestBed.inject(ZONE)();
  seedMeasurements(
    TestBed.inject(SYNC_TRANSPORT) as FakeServer,
    local(TestBed.inject(NOW)(), zone).day,
  );
  seedWeights(
    TestBed.inject(SYNC_TRANSPORT) as FakeServer,
    local(TestBed.inject(NOW)(), zone).day,
    zone,
  );
  const router = TestBed.inject(Router);
  const fixture = TestBed.createComponent(App);
  const session = TestBed.inject(SessionService);
  const app = fixture.nativeElement as HTMLElement;
  const button = (label: string) => {
    const found = Array.from(app.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === label,
    );
    if (!found) throw new Error('Missing button ' + label);
    return found;
  };
  const input = (selector: string, value: string) => {
    const field = app.querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    return field;
  };
  const stable = async () => {
    await settle();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  async function open(url = '/acceso') {
    fixture.detectChanges();
    await router.navigateByUrl(url);
    await stable();
    return app;
  }
  return {
    app,
    router,
    session,
    store,
    fake,
    button,
    input,
    open,
    stable,
    fixture,
    // The client loads asynchronously, so the first read starts after setup returns.
    finishLoading: () => finishLoading?.(),
  };
}

function render(url: string) {
  return setup(ready).open(url);
}

describe('Navigation', () => {
  it('announces weigh-in errors, keeps notes and focuses the first invalid control', async () => {
    const { open, app, input, button, stable } = setup(ready);
    await open('/registrar/peso');
    const notes = input('#notes', 'Ejemplo');
    expect(button('Bajar 0,1 kg').disabled).toBe(true);
    expect(button('Subir 0,1 kg').disabled).toBe(true);
    button('Con bioimpedancia').click();
    await stable();
    button('Guardar').click();
    await stable();
    expect(app.querySelectorAll('[role=alert]')).toHaveLength(5);
    expect(document.activeElement).toBe(app.querySelector('.days button'));
    expect(notes.value).toBe('Ejemplo');
    const [repeat, historical] = app.querySelectorAll<HTMLInputElement>('[role=switch]');
    repeat.click();
    await stable();
    historical.click();
    await stable();
    expect(repeat.checked).toBe(false);
    expect(historical.checked).toBe(true);
    input('#weight', '30,01');
    expect(button('Bajar 0,1 kg').disabled).toBe(true);
    input('#weight', '249.99');
    expect(button('Subir 0,1 kg').disabled).toBe(true);
  });
  it('keeps entered estimates while switching type and omits them from a weight-only entry', async () => {
    const { open, app, input, button, stable, router } = setup(ready);
    await open('/registrar/peso');
    expect(app.querySelector('nav .active')?.getAttribute('href')).toBe('/registrar');
    button('Ahora').click();
    button('Con bioimpedancia').click();
    button('Báscula del gimnasio').click();
    await stable();
    input('#weight', '72,2');
    const fat = '.estimates input';
    input(fat, '30.5');
    button('Solo peso').click();
    await stable();
    expect(app.querySelector(fat)).toBeNull();
    button('Con bioimpedancia').click();
    await stable();
    expect(app.querySelector<HTMLInputElement>(fat)?.value).toBe('30.5');
    button('Solo peso').click();
    await stable();
    button('Guardar').click();
    await stable();
    expect(router.url).toBe('/cuerpo');
    expect(app.textContent).toContain('Guardado en este dispositivo.');
    expect(app.querySelector('article')?.textContent).not.toContain('Estimaciones');
    app.querySelector<HTMLButtonElement>('article button')?.click();
    await stable();
    expect(app.querySelector<HTMLInputElement>('#weight')?.value).toBe('72,2');
    input('#notes', 'Nota editada');
    button('Guardar').click();
    await stable();
    expect(app.textContent).toContain('Guardado en este dispositivo.');
  });
  it.each(pages)('renders %s with its title and current link', async (url, title) => {
    const app = await render(url);
    expect(document.title).toBe(title);
    expect(app.querySelector('h1')?.textContent).toBe(title);
    if (url === '/diario') expect(app.querySelectorAll('app-section-tile')).toHaveLength(7);
    else if (url === '/cuerpo')
      expect(app.querySelector('main .card')?.textContent).toContain('Último peso');
    const active = app.querySelectorAll('nav a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute('href')).toBe(url);
    expect(
      Array.from(app.querySelectorAll('nav a'), (link) => link.getAttribute('aria-label')),
    ).toEqual(
      window.matchMedia('(min-width: 1024px)').matches
        ? ['Registrar', 'Inicio', 'Diario', 'Cuerpo', 'Tratamiento']
        : pages.map((page) => page[1]),
    );
  });
  it('redirects unknown addresses to Inicio', async () => {
    const app = await render('/desconocida');
    expect(TestBed.inject(Router).url).toBe('/');
    expect(app.querySelector('h1')?.textContent).toBe('Inicio');
  });
  it('shows all statuses and keeps pending alongside the main status', async () => {
    const app = await render('/estilos');
    expect(document.title).toBe('Estilos');
    expect(app.querySelectorAll('nav a')).toHaveLength(5);
    expect(
      Array.from(app.querySelectorAll('app-record-status'), (status) =>
        Array.from(status.children, (child) => child.textContent?.trim()),
      ),
    ).toEqual([
      ['Sin registrar'],
      ['Como siempre'],
      ['Sin síntomas'],
      ['Registrado', 'Pendiente de enviar'],
      ['Dos versiones, elige una'],
    ]);
  });
});

describe('Route protection', () => {
  for (const [name, state] of Object.entries({
    'signed-out': {},
    'needs-totp': needs,
    'totp-expired': expired,
  })) {
    it.each([
      ...pages,
      ['/tratamiento/pauta'],
      ['/tratamiento/fechas'],
      ['/registrar/medidas'],
      ['/unknown'],
      ['/registrar/inyeccion'],
    ])('protects %s while ' + name, async (url) => {
      const { router, open, app } = setup(state);
      await open(url);
      expect(router.url).toBe('/acceso');
      expect(app.querySelector('nav,app-diary-page,app-placeholder,app-home')).toBeNull();
    });
  }
  it.each([...pages, ['/registrar/inyeccion'], ['/tratamiento/pauta'], ['/tratamiento/fechas']])(
    'waits before mounting %s while loading',
    async (url) => {
      const { router, app, fixture, finishLoading, session } = setup({}, true);
      fixture.detectChanges();
      const navigation = router.navigateByUrl(url);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(app.querySelector('router-outlet + *')).toBeNull();
      expect(session.state).toBe('loading');
      fixture.detectChanges();
      expect(app.querySelector('[role=status]')?.textContent).toBe('Cargando…');
      finishLoading();
      await navigation;
      await fixture.whenStable();
      expect(router.url).toBe('/acceso');
      expect(app.querySelector('.loading')).toBeNull();
    },
  );
  it('destroys the diary on expiry when returning to the foreground', async () => {
    const { open, fake, stable, router, app } = setup({ ...ready, factors: two });
    await open('/diario');
    const tile = app.querySelector('app-section-tile')!;
    expect(tile.isConnected).toBe(true);
    fake.state.methods = expired.methods;
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await stable();
    expect(tile.isConnected).toBe(false);
    expect(router.url).toBe('/acceso');
    expect(app.textContent).toContain('Han pasado 30 días');
  });
});

describe('Access', () => {
  it('shows only the header and loading status until the session resolves', async () => {
    const { open, app } = setup({}, true);
    await open();
    expect(app.querySelector('h1')?.textContent).toBe('Monjuaro');
    expect(app.textContent).toContain('Cargando…');
    expect(app.querySelector('form,nav')).toBeNull();
  });
  it('returns to the password step with the email only', async () => {
    const { open, input, button, stable, app, fake, store } = setup({ factors: one });
    // The password fake stores a placeholder. Give the outbox a real test owner.
    const signIn = fake.client.auth.signInWithPassword.bind(fake.client.auth);
    vi.spyOn(fake.client.auth, 'signInWithPassword').mockImplementationOnce(async (credentials) => {
      const result = await signIn(credentials);
      if (!result.error) storeFakeSession(store, { aal: 'aal1', amr: [] });
      return result;
    });
    await open();
    const mail = input('[type=email]', 'persona@example.invalid');
    input('#password', 'inventada');
    button('Continuar').click();
    await stable();
    expect(TestBed.inject(SyncService).userId).toBe('synthetic-user');
    button('Volver').click();
    await stable();
    expect(fake.calls).toContain('signOut:local');
    expect(app.querySelector<HTMLInputElement>('[type=email]')?.value).toBe(mail.value);
    expect(app.querySelector<HTMLInputElement>('#password')?.value).toBe('');
  });
  it('checks a paused outbox from Código without trying to send', async () => {
    const { open, app, button, stable, fake } = setup({ ...needs, factors: one });
    await open();
    const sync = TestBed.inject(SyncService);
    await sync.enqueueInsert('body_reading', { id: crypto.randomUUID(), notes: 'nota inventada' });
    await sync.flush();
    expect(sync.state().paused).toContain('needs-totp');
    const flush = vi.spyOn(sync, 'flush');
    const dialog = app.querySelector('app-sign-out dialog') as HTMLDialogElement;
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    button('Volver').click();
    await stable();
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Hay 1 cambio sin enviar');
    expect(dialog.textContent).not.toContain('nota inventada');
    expect(flush).not.toHaveBeenCalled();
    expect(fake.calls).not.toContain('signOut:local');
    button('Seguir con la sesión abierta').click();
    await stable();
    expect(await sync.pendingSummary()).toHaveLength(1);
  });
  it('completes sign-out from Código even if storage becomes unreadable after deletion', async () => {
    const { open, app, button, stable, input, session, fake } = setup({ ...needs, factors: one });
    await open();
    const sync = TestBed.inject(SyncService);
    const stored = await TestBed.inject(OUTBOX_STORE_FACTORY)(sync.userId!);
    await sync.enqueueInsert('body_reading', { id: crypto.randomUUID(), notes: 'nota inventada' });
    await sync.flush();
    expect(await stored.list()).toHaveLength(1);
    const dialog = app.querySelector<HTMLDialogElement>('app-sign-out dialog')!;
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    button('Volver').click();
    await stable();
    const remove = 'Borrar los cambios y cerrar sesión';
    button(remove).click();
    input('#confirm-delete', 'BORRAR');
    // The next read would fail. A committed deletion needs no further read.
    const read = vi
      .spyOn(MemoryOutboxStore.prototype, 'list')
      .mockRejectedValueOnce(new DOMException('lectura fallida', 'UnknownError'));
    button(remove).click();
    await stable();
    expect(read).not.toHaveBeenCalled();
    await expect(stored.list()).rejects.toMatchObject({ name: 'UnknownError' });
    expect(await stored.list()).toEqual([]);
    expect(session.state).toBe('signed-out');
    expect(fake.calls).toContain('signOut:local');
    expect(app.textContent).not.toContain('No se han podido borrar los cambios');
    expect(app.textContent).not.toContain('lectura fallida');
    stored.close();
  });
  it('uses the available name if the second name is taken', async () => {
    const { open, session, button, stable } = setup({
      ...ready,
      factors: [{ id: 'two', friendly_name: 'Segundo dispositivo' }],
    });
    const enrol = vi.spyOn(session, 'enrolTotp');
    await open();
    button('Empezar').click();
    await stable();
    expect(enrol).toHaveBeenCalledWith('Móvil principal');
  });
  it('opens Inicio with two verified factors', async () => {
    const { open, router } = setup({ ...ready, factors: two });
    await open();
    expect(router.url).toBe('/');
  });
  it('retries a failed list without offering enrolment', async () => {
    const { session, open, app, button, stable } = setup({ ...needs, factors: one });
    vi.spyOn(session, 'listTotpFactors').mockRejectedValueOnce(new AuthFailure('network'));
    await open();
    expect(app.textContent).toContain('No hay conexión con el servidor.');
    expect(app.textContent).not.toContain('Empezar');
    button('Reintentar').click();
    await stable();
    expect(app.textContent).toContain('Paso 2 de 2');
  });
  const errors: [AuthFailureKind, string][] = [
    ['invalid-credentials', 'El correo o la contraseña no son correctos.'],
    ['invalid-code', 'El código no es válido o ha caducado. Prueba con el siguiente.'],
    ['rate-limited', 'Demasiados intentos. Espera unos minutos y vuelve a probar.'],
    ['network', 'No hay conexión con el servidor.'],
    ['unexpected', 'Algo ha fallado. Inténtalo otra vez.'],
  ];
  it.each(errors)('announces %s and clears and focuses the field', async (kind, message) => {
    const password = kind !== 'invalid-code';
    const failure = new AuthFailure(kind);
    const { open, button, input, app, stable } = setup(
      password ? { signInError: failure } : { ...needs, factors: two, verifyError: failure },
    );
    await open();
    if (password) input('[type=email]', 'persona@example.invalid');
    const field = password ? input('#password', 'inventada') : input('#digits', '123 456');
    button(password ? 'Continuar' : 'Verificar').click();
    await stable();
    expect(app.querySelector('[role=alert]')?.textContent).toBe(message);
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);
  });
  it('selects a device, normalizes pasted digits and waits for submit', async () => {
    const { open, input, button, fake, app, stable, router } = setup({ ...needs, factors: two });
    await open();
    expect(app.textContent).toContain('Código 2');
    app.querySelectorAll<HTMLInputElement>('[type=radio]')[1].click();
    input('#digits', '123 4');
    expect(button('Verificar').disabled).toBe(true);
    expect(input('#digits', '123 45x67').value).toBe('123456');
    expect(fake.calls).toEqual([]);
    button('Verificar').click();
    await stable();
    expect(fake.calls).toEqual(['verify:two']);
    expect(router.url).toBe('/');
  });
  it('starts each enrolment once and drops the key and QR on verification', async () => {
    const { open, button, input, app, fake, stable, session, router } = setup(needs);
    const enrol = vi.spyOn(session, 'enrolTotp');
    await open();
    for (const factor of [...one, { id: 'two', friendly_name: 'Segundo dispositivo' }]) {
      expect(enrol).toHaveBeenCalledTimes(fake.state.factors.length);
      button('Empezar').click();
      button('Empezar').click();
      await stable();
      expect(enrol).toHaveBeenCalledTimes(fake.state.factors.length + 1);
      expect(enrol).toHaveBeenLastCalledWith(factor.friendly_name);
      button('Mostrar la clave').click();
      await stable();
      expect(app.querySelectorAll('img,strong')).toHaveLength(2);
      fake.state.factors.push(factor);
      input('#digits', '123456');
      button('Verificar').click();
      await stable();
      expect(app.querySelector('img,strong')).toBeNull();
    }
    button('Entrar').click();
    await stable();
    expect(router.url).toBe('/');
  });
  it.each(['leave', 'sign out'])(
    'opens second setup with one factor and clears on %s',
    async (action) => {
      const { open, app, button, stable, router, session } = setup({ ...ready, factors: one });
      const enrol = vi.spyOn(session, 'enrolTotp');
      await open();
      expect(app.textContent).toContain('Verificado');
      expect(enrol).not.toHaveBeenCalled();
      button('Empezar').click();
      await stable();
      expect(enrol).toHaveBeenCalledWith('Segundo dispositivo');
      button('Mostrar la clave').click();
      await stable();
      expect(app.querySelectorAll('img,strong')).toHaveLength(2);
      if (action === 'leave') await router.navigateByUrl('/');
      else button('Cerrar sesión').click();
      await stable();
      expect(app.querySelector('img,strong')).toBeNull();
    },
  );
});

describe('Inicio', () => {
  it('opens the injection form without selecting a day or a planned date', async () => {
    const { open, app, stable, router } = setup(ready);
    await open('/');
    app.querySelector<HTMLAnchorElement>('app-home a[href="/registrar/inyeccion"]')!.click();
    await stable();
    expect(router.url).toBe('/registrar/inyeccion');
    expect(app.querySelectorAll('app-moment .days [aria-pressed="false"]').length).toBeGreaterThan(
      0,
    );
    expect(app.querySelector('app-moment .days [aria-pressed="true"]')).toBeNull();
    expect(app.querySelector<HTMLSelectElement>('#plan')?.value).toBe('unset');
  });
  it.each(['one', 'two', 'unavailable'])(
    'offers setup only for one verified factor (%s)',
    async (mode) => {
      const { open, app, session } = setup({ ...ready, factors: mode === 'two' ? two : one });
      if (mode === 'unavailable')
        vi.spyOn(session, 'listTotpFactors').mockRejectedValue(new AuthFailure('network'));
      await open('/');
      expect(!!app.querySelector('main a[href="/acceso"]')).toBe(mode === 'one');
    },
  );
  it('warns on access when only local sign-out succeeded', async () => {
    const { open, button, stable, router, app } = setup({ ...ready, signOutThrows: true });
    await open('/');
    button('Cerrar sesión').click();
    await stable();
    expect(router.url).toBe('/acceso');
    expect(app.textContent).toContain(
      'Se ha cerrado la sesión en este dispositivo, pero el servidor no ha respondido y allí puede seguir abierta.',
    );
  });
  it('does not claim sign-out if local removal fails', async () => {
    const { open, button, stable, router, app, store } = setup(ready);
    vi.spyOn(store, 'removeItem').mockImplementation(() => {
      throw new Error();
    });
    await open('/');
    button('Cerrar sesión').click();
    await stable();
    expect(router.url).toBe('/');
    expect(app.querySelector('[role=alert]')?.textContent).toBe(
      'No se ha podido cerrar la sesión. Inténtalo otra vez.',
    );
  });
});

describe('Treatment navigation', () => {
  it('keeps Registrar active, leaves real fields blank and retains a manual choice', async () => {
    const { app, open, button, stable } = setup(ready);
    await open('/registrar');
    expect(Array.from(app.querySelectorAll('main a'), (a) => a.getAttribute('href'))).toEqual([
      '/registrar/inyeccion',
      '/diario',
      '/tratamiento',
      '/registrar/peso',
      '/registrar/medidas',
    ]);
    app.querySelector<HTMLAnchorElement>('a[href="/registrar/inyeccion"]')!.click();
    await stable();
    expect(document.title).toBe('Inyección');
    expect(app.querySelector('nav .active')?.getAttribute('href')).toBe('/registrar');
    expect(app.querySelector('button[aria-pressed=true]')).toBeNull();
    expect(app.querySelector<HTMLInputElement>('[type=time]')?.value).toBe('');
    const plan = app.querySelector<HTMLSelectElement>('#plan')!;
    expect(plan.value).toBe('unset');
    button('Ahora').click();
    await stable();
    expect(plan.value).toBe('p3');
    plan.value = '';
    plan.dispatchEvent(new Event('change'));
    app.querySelector<HTMLButtonElement>('.days button')!.click();
    await stable();
    expect(plan.value).toBe('');
  });
  it('announces errors without clearing notes and focuses the first invalid control', async () => {
    const { app, open, input, button, stable } = setup(ready);
    await open('/registrar/inyeccion');
    const notes = input('#notes', 'Ejemplo');
    button('Guardar').click();
    await stable();
    expect(app.querySelectorAll('[role=alert]')).toHaveLength(4);
    expect(document.activeElement).toBe(app.querySelector('.days button'));
    expect(notes.value).toBe('Ejemplo');
  });
  it('opens a pending day, adds with real time, then edits the same record', async () => {
    const { app, router, open, button, input, stable } = setup(ready);
    await open('/tratamiento');
    button('Registrar con su fecha real').click();
    await stable();
    expect(app.querySelector<HTMLSelectElement>('#plan')?.value).toBe('p3');
    expect(app.querySelector<HTMLInputElement>('[type=time]')?.value).toBe('');
    expect(app.querySelector('.days [aria-pressed=true]')).toBeNull();
    button('Ahora').click();
    button('Brazo').click();
    button('Lado izquierdo').click();
    button('Guardar').click();
    await stable();
    expect(router.url).toBe('/tratamiento');
    expect(app.querySelector('[role=status]')?.textContent).toContain(
      'Guardado en este dispositivo.',
    );
    expect(app.querySelector('.history app-entry-card')?.textContent).toContain('Brazo izquierdo');
    button('Editar').click();
    await stable();
    expect(app.querySelector<HTMLSelectElement>('#plan')?.value).toBe('p3');
    button('Cambiar').click();
    await stable();
    input('[inputmode=decimal]', '1,25');
    input('textarea', 'Ejemplo');
    button('Guardar').click();
    await stable();
    expect(app.querySelectorAll('.history app-entry-card')).toHaveLength(4);
    expect(app.querySelector('.history app-entry-card')?.textContent).toContain('1,25 mg');
  });
});

describe('Measurement navigation', () => {
  const route = '/registrar/medidas';
  const date = 'input[type=date]';
  const add = 'Guardar';
  const apply = 'Guardar';
  it('shows a new measurement on returning home without reloading', async () => {
    const { open, app, button, input, stable } = setup(ready);
    await open('/');
    expect(app.textContent).not.toContain('32,7 cm');
    app.querySelector<HTMLAnchorElement>('a[href="/registrar/medidas"]')!.click();
    await stable();
    button('Hoy').click();
    input('#neck', '32,7');
    button(add).click();
    await stable();
    app.querySelector<HTMLAnchorElement>('nav a[href="/"]')!.click();
    await stable();
    expect(app.querySelector('app-home')?.textContent).toContain('32,7 cm');
  });
  it('starts blank, announces errors and focuses the first one', async () => {
    const { open, app, stable, button, input } = setup(ready);
    await open(route);
    expect(app.querySelector('nav .active')?.getAttribute('href')).toBe('/registrar');
    expect(app.querySelectorAll('[inputmode=decimal]')).toHaveLength(9);
    expect(app.querySelector('input:checked')).toBeNull();
    button(add).click();
    await stable();
    expect(document.activeElement).toBe(app.querySelector(date));
    expect(app.textContent).toContain('Escribe al menos una medida.');
    button('Hoy').click();
    input('#neck', '10.00');
    button(add).click();
    await stable();
    expect(document.activeElement?.id).toBe('neck');
    expect(app.querySelector<HTMLInputElement>('#neck')?.value).toBe('10.00');
    input('#neck', '10,0');
    button(add).click();
    await stable();
    expect(app.textContent).toContain('Guardado en este dispositivo.');
    expect(app.textContent).toContain('10,0 cm');
  });
  it('requires explicit correction when a day conflicts and keeps the original identity and flag', async () => {
    const { open, app, stable, button, input, router } = setup(ready);
    await open(route);
    const store = TestBed.inject(MeasurementStore);
    const chest = store.rows().find((r) => r.zoneId === 'chest')!;
    const field = input('#chest', '91,5');
    input(date, chest.measuredOn);
    expect(app.textContent).toContain('Ya hay una medida de esta zona ese día.');
    button(add).click();
    await stable();
    expect(store.rows()).toHaveLength(7);
    expect(document.activeElement).toBe(field);
    app.querySelector<HTMLButtonElement>('#correct-chest')!.click();
    await stable();
    expect(field.value).toBe('91,5');
    button(apply).click();
    await stable();
    expect(router.url).toBe('/cuerpo');
    expect(store.rows()).toHaveLength(7);
    expect(store.rows().find((r) => r.id === chest.id)).toEqual({ ...chest, valueCm: 91.5 });
    expect(app.textContent).toContain('Guardado en este dispositivo.');
  });
  it('opens the chosen history entry without URL data, rejects an empty correction and allows undo', async () => {
    const { open, app, stable, button, input, router } = setup(ready);
    await open('/cuerpo');
    const history = app.querySelector('details:has([aria-label="Historial de Cintura"])')!;
    history.querySelector('summary')!.click();
    history.querySelector('button')!.click();
    await stable();
    expect(router.url).toBe(route);
    expect(document.title).toBe('Medidas');
    expect(app.querySelector<HTMLInputElement>('#waist')?.value).toBe('79,5');
    input('#waist', '');
    button(apply).click();
    await stable();
    expect(app.textContent).toContain('Escribe una medida entre 10 y 200 cm');
    button('No corregir').click();
    await stable();
    expect(app.querySelector('#waist')).toBeNull();
    expect(app.textContent).toContain('Ya registrada ese día: 79,5 cm.');
  });
  it('cancels a day change or discards only open corrections', async () => {
    const { open, app, input, button, stable } = setup(ready);
    await open(route);
    const store = TestBed.inject(MeasurementStore);
    const day = store.rows().find((r) => r.zoneId === 'hip')!.measuredOn;
    const dialog = app.querySelector('dialog')!;
    dialog.showModal = () => (dialog.open = true);
    dialog.close = () => (dialog.open = false);
    const field = input(date, day);
    app.querySelector<HTMLButtonElement>('#correct-hip')!.click();
    await stable();
    input('#hip', '101');
    const neck = input('#neck', '30');
    button('Hoy').click();
    await stable();
    expect(dialog.open).toBe(true);
    button('Seguir editando').click();
    await stable();
    expect(field.value).toBe(day);
    expect(app.querySelector<HTMLInputElement>('#hip')?.value).toBe('101');
    button('Hoy').click();
    await stable();
    button('Cambiar de día').click();
    await stable();
    expect(field.value).toBe(store.today());
    expect(app.querySelector<HTMLInputElement>('#hip')?.value).toBe('');
    expect(neck.value).toBe('30');
  });
});

describe('App updates', () => {
  function withWorker(isEnabled = true) {
    const worker = {
      isEnabled,
      versionUpdates: new Subject<VersionEvent>(),
      unrecoverable: new Subject<UnrecoverableStateEvent>(),
      checkForUpdate: vi.fn<SwUpdate['checkForUpdate']>().mockResolvedValue(false),
    };
    TestBed.configureTestingModule({ providers: [{ provide: SwUpdate, useValue: worker }] });
    const page = setup({ ...ready, factors: one });
    const reload = vi
      .spyOn(TestBed.inject(AppUpdates), 'reload')
      .mockImplementation(() => undefined);
    return { ...page, worker, reload };
  }

  const heading = 'Hay una versión nueva';

  it('ignores a disabled worker', async () => {
    const { worker, open, app, stable } = withWorker(false);
    await open('/');
    worker.unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'missing file' });
    TestBed.inject(AppUpdates).check();
    await stable();
    expect(worker.checkForUpdate).not.toHaveBeenCalled();
    expect(app.textContent).not.toContain(heading);
  });

  it('waits for a ready version and a manual reload on Inicio', async () => {
    const { worker, open, app, button, stable, reload } = withWorker();
    await open('/registrar/peso');
    const latestVersion = { hash: 'new' };
    worker.versionUpdates.next({ type: 'VERSION_DETECTED', version: latestVersion });
    expect(TestBed.inject(AppUpdates).available()).toBe(false);
    worker.versionUpdates.next({
      type: 'VERSION_READY',
      currentVersion: { hash: 'old' },
      latestVersion,
    });
    await stable();
    expect(app.textContent).not.toContain(heading);
    await open('/');
    expect(app.querySelector('[aria-live="polite"] h2')?.textContent).toBe(heading);
    expect(app.textContent).toMatch(/Falta tu segundo código.*Hay una versión nueva/s);
    expect(reload).not.toHaveBeenCalled();
    button('Actualizar').click();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('announces an unrecoverable version without moving focus or reloading', async () => {
    const { worker, open, app, stable, reload } = withWorker();
    await open('/');
    const link = app.querySelector('a')!;
    link.focus();
    worker.unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'missing file' });
    await stable();
    expect(app.textContent).toContain(heading);
    expect(document.activeElement).toBe(link);
    expect(reload).not.toHaveBeenCalled();
  });

  it('silently handles failed checks on return to the foreground', async () => {
    const { worker, open, app, stable } = withWorker();
    await open('/');
    worker.checkForUpdate.mockRejectedValue(new Error('offline'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(worker.checkForUpdate).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await stable();
    expect(worker.checkForUpdate).toHaveBeenCalledOnce();
    expect(app.textContent).not.toContain(heading);
  });
});
