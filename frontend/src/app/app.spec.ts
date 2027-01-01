import { SyncService, SYNC_TRANSPORT } from './core/sync/sync.service';
import { FakeServer } from './core/sync/testing/fake-server';
import { seedMeasurements } from './features/body/measurement-testing';
import { seedWeights } from './features/body/weight-testing';
import { local } from './shared/dates';
import { NOW, ZONE } from './shared/clock';
import { transportProviders, settle } from './features/treatment/treatment-testing';
import { SwUpdate, VersionEvent, UnrecoverableStateEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { AppUpdates } from './app-updates';
import { MeasurementStore } from './features/body/measurement-store';
import { AuthFailure, AuthFailureKind } from './core/auth/auth-failure';
import { SessionService } from './core/auth/session.service';
import { GoogleAnswer, GoogleSignIn } from './core/auth/google-sign-in';
import {
  FakeAuthState,
  fakeIdentity,
  fakeUser,
  storeFakeSession,
} from './core/auth/testing/fake-identity';
import { MemoryStore, SESSION_STORE } from './core/supabase/session-storage';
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

const ready: Partial<FakeAuthState> = { user: fakeUser() };

function setup(
  initial: Partial<FakeAuthState> = {},
  loading = false,
  answer: GoogleAnswer | null = null,
) {
  const store = new MemoryStore();
  if (initial.user) storeFakeSession(store);
  const fake = fakeIdentity(initial);
  let finishLoading: (() => void) | undefined;
  if (loading) {
    vi.spyOn(fake.identity, 'token').mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishLoading = resolve));
      return null;
    });
  }
  const google = { take: () => answer, leave: vi.fn(async () => undefined) };
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes),
      ...transportProviders(),
      ...fake.providers,
      { provide: SESSION_STORE, useValue: store },
      { provide: GoogleSignIn, useValue: google },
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
    google,
    button,
    input,
    open,
    stable,
    fixture,
    // The library loads asynchronously, so the first read starts after setup returns.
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
  it.each([
    ...pages,
    ['/tratamiento/pauta'],
    ['/tratamiento/fechas'],
    ['/registrar/medidas'],
    ['/unknown'],
    ['/registrar/inyeccion'],
  ])('protects %s without a session', async (url) => {
    const { router, open, app } = setup();
    await open(url);
    expect(router.url).toBe('/acceso');
    expect(app.querySelector('nav,app-diary-page,app-placeholder,app-home')).toBeNull();
  });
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
  it('destroys the diary if the session ended when returning to the foreground', async () => {
    const { open, fake, stable, router, app } = setup(ready);
    await open('/diario');
    const tile = app.querySelector('app-section-tile')!;
    expect(tile.isConnected).toBe(true);
    fake.state.user = null;
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await stable();
    expect(tile.isConnected).toBe(false);
    expect(router.url).toBe('/acceso');
  });
});

describe('Access', () => {
  it('shows only the header and loading status until the session resolves', async () => {
    const { open, app } = setup({}, true);
    await open();
    expect(app.querySelector('h1')?.textContent).toBe('Seguimiento');
    expect(app.textContent).toContain('Cargando…');
    expect(app.querySelector('form,nav')).toBeNull();
  });
  it('goes to Google once per press', async () => {
    const { open, button, stable, google } = setup();
    await open();
    button('Entrar con Google').click();
    button('Entrar con Google').click();
    await stable();
    expect(google.leave).toHaveBeenCalledTimes(1);
    expect(button('Entrar con Google').disabled).toBe(false);
  });
  it('opens Inicio when it comes back from Google', async () => {
    const { open, router, fake } = setup({}, false, { idToken: 'one-time', nonce: 'n' });
    await open();
    expect(fake.calls[0]).toBe('google:one-time:n');
    expect(router.url).toBe('/');
    expect(TestBed.inject(SyncService).userId).toBe('synthetic-user');
  });
  it('signs in with an email and a password, and does not keep the password', async () => {
    const { open, app, button, stable, input, router, fake } = setup({
      signInError: new AuthFailure('invalid-credentials'),
    });
    await open();
    input('#email', 'user@example.test');
    const password = input('#password', 'Synthetic-1');
    button('Mostrar').click();
    await stable();
    expect(password.type).toBe('text');
    button('Entrar').click();
    await stable();
    expect(app.querySelector('[role=alert]')?.textContent).toBe(
      'El correo o la contraseña no son correctos.',
    );
    expect(password.value).toBe('');
    expect(app.querySelector<HTMLInputElement>('#email')?.value).toBe('user@example.test');
    fake.state.signInError = null;
    input('#password', 'Synthetic-2');
    button('Entrar').click();
    await stable();
    expect(fake.calls.filter((call) => call === 'password:user@example.test')).toHaveLength(2);
    expect(router.url).toBe('/');
  });
  it('sends the email for a forgotten password, and says the same for any address', async () => {
    const { open, app, button, stable, input, fake } = setup({
      signInError: { code: 'auth/user-not-found' },
    });
    await open();
    input('#email', 'user@example.test');
    button('He olvidado mi contraseña').click();
    await stable();
    button('Enviar correo').click();
    await stable();
    expect(fake.calls).toEqual(['reset:user@example.test']);
    expect(app.querySelector('[role=status]')?.textContent).toContain('Si hay una cuenta');
    button('Volver').click();
    await stable();
    expect(app.querySelector('#password')).not.toBeNull();
  });
  it('creates an account from its own screen, with a link to the privacy notice', async () => {
    const { open, app, button, stable, input, router, fake } = setup({
      signInError: new AuthFailure('email-in-use'),
    });
    await open();
    app.querySelector<HTMLAnchorElement>('a[href="/registro"]')!.click();
    await stable();
    expect(document.title).toBe('Crear cuenta');
    expect(app.querySelector('nav')).toBeNull();
    expect(app.querySelector('a[href="/privacidad"]')).not.toBeNull();
    input('#name', ' Ejemplo ');
    input('#email', 'user@example.test');
    input('#password', 'Synthetic-1');
    button('Crear cuenta').click();
    await stable();
    expect(app.querySelector('[role=alert]')?.textContent).toContain('Ya hay una cuenta');
    fake.state.signInError = null;
    button('Crear cuenta').click();
    await stable();
    expect(fake.calls).toContain('register:Ejemplo:user@example.test');
    expect(router.url).toBe('/');
  });
  it('shows the privacy notice without a session', async () => {
    const { open, app, router } = setup();
    await open('/privacidad');
    expect(router.url).toBe('/privacidad');
    expect(app.querySelector('nav')).toBeNull();
    expect(app.textContent).toContain('Ninguna otra cuenta puede ver los tuyos');
  });
  const errors: [AuthFailureKind, string][] = [
    ['not-allowed', 'Esa cuenta está bloqueada.'],
    ['cancelled', 'No has terminado de entrar con Google. Inténtalo otra vez.'],
    ['rate-limited', 'Demasiados intentos. Espera unos minutos y vuelve a probar.'],
    ['network', 'No hay conexión con el servidor.'],
    ['unexpected', 'Algo ha fallado. Inténtalo otra vez.'],
  ];
  it.each(errors)('announces %s, coming back or leaving, and can try again', async (kind, text) => {
    const { open, button, app, stable, google } = setup({}, false, { failure: kind });
    google.leave.mockRejectedValueOnce(new AuthFailure(kind));
    await open();
    const alert = () => app.querySelector('[role=alert]')?.textContent;
    expect(alert()).toBe(text);
    button('Entrar con Google').click();
    await stable();
    expect(alert()).toBe(text);
    button('Entrar con Google').click();
    await stable();
    expect(alert()).toBeUndefined();
  });
});

describe('Tu cuenta', () => {
  async function openAccount(user = fakeUser()) {
    const page = setup({ user });
    await page.open('/cuenta');
    const dialog = page.app.querySelector<HTMLDialogElement>('app-leave-dialog dialog')!;
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    return page;
  }
  it('deletes the records, the changes on this device and the account', async () => {
    const { app, button, stable, fake, router } = await openAccount();
    const finish = vi.spyOn(TestBed.inject(SyncService), 'finishSignOut');
    expect(app.textContent).toContain('prueba@example.invalid');
    button('Borrar mi cuenta').click();
    await stable();
    expect(fake.calls).toEqual([]);
    button('Borrar todo').click();
    await stable();
    await stable();
    expect(fake.calls).toEqual(['delete', 'deleteUser', 'signOut']);
    expect(finish).toHaveBeenCalledExactlyOnceWith({ discard: true });
    expect(router.url).toBe('/acceso');
  });
  it('deletes nothing if she changes her mind or signed in a while ago', async () => {
    const page = await openAccount();
    page.button('Borrar mi cuenta').click();
    await page.stable();
    page.button('Conservar mi cuenta').click();
    await page.stable();
    page.fake.state.user = { ...fakeUser(), signedInAt: Date.now() - 600_000 };
    page.button('Borrar mi cuenta').click();
    await page.stable();
    expect(page.app.querySelector('[role=alert]')?.textContent).toContain('vuelve a entrar');
    expect(page.fake.calls).toEqual([]);
    expect(page.router.url).toBe('/cuenta');
  });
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
    const page = setup(ready);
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
