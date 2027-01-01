import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { test } from './auth';

// Keep sign-in requests visible to routing. The offline test runs with the worker enabled.
test.use({ serviceWorkers: 'block' });
function heading(page: Page, name: string) {
  return page.getByRole('heading', { name, exact: true });
}
function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}
async function login(page: Page) {
  await button(page, 'Entrar con Google').click();
}
test('signs in with a password, says when it is wrong and stays open after a reload', async ({
  page,
}) => {
  await page.goto('/');
  const password = page.getByLabel('Contraseña', { exact: true });
  await page.getByLabel('Correo', { exact: true }).fill('prueba@example.invalid');
  await password.fill('otra');
  await button(page, 'Entrar').click();
  await expect(page.getByRole('alert')).toHaveText('El correo o la contraseña no son correctos.');
  await expect(password).toHaveValue('');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await password.fill('Synthetic-1');
  await button(page, 'Entrar').click();
  await expect(heading(page, 'Inicio')).toBeVisible();
  await page.reload();
  await expect(heading(page, 'Inicio')).toBeVisible();
});
async function signedOut(page: Page) {
  await expect(heading(page, 'Entrar')).toBeVisible();
  await expect(page).toHaveURL('/acceso');
  await expect(page.getByRole('navigation')).toHaveCount(0);
}
test.describe('leaving Google without choosing an account', () => {
  test.use({ rejection: 'account' });
  test('stays on Entrar and can try again', async ({ page }) => {
    await page.goto('/');
    await login(page);
    await expect(page.getByRole('alert')).toHaveText(
      'No has terminado de entrar con Google. Inténtalo otra vez.',
    );
    await signedOut(page);
    await expect(button(page, 'Entrar con Google')).toBeEnabled();
  });
});
test.describe('a refused return from Google', () => {
  test.use({ rejection: 'token' });
  test('stays on Entrar', async ({ page }) => {
    await page.goto('/');
    await login(page);
    await expect(page.getByRole('alert')).toBeVisible();
    await signedOut(page);
  });
});
test('a link with an invented answer opens nothing', async ({ page }) => {
  await page.goto('/acceso#id_token=invented&state=invented');
  await signedOut(page);
  await expect(page.getByRole('alert')).toBeVisible();
});
test('creates an account, reads the privacy notice and deletes the account', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Crear cuenta' }).click();
  await check(page, 'Crear cuenta');
  await widths(page);
  await page.getByRole('link', { name: 'aviso de privacidad' }).click();
  await check(page, 'Privacidad');
  await widths(page);
  await button(page, 'Volver').click();
  await page.getByLabel('Nombre', { exact: true }).fill('Persona');
  await page.getByLabel('Correo', { exact: true }).fill('prueba@example.invalid');
  await page.getByLabel('Contraseña', { exact: true }).fill('Synthetic-1');
  await button(page, 'Crear cuenta').click();
  await expect(heading(page, 'Inicio')).toBeVisible();
  await page.getByRole('link', { name: 'Tu cuenta' }).click();
  await check(page, 'Tu cuenta');
  await widths(page);
  await expect(page.getByText('prueba@example.invalid')).toBeVisible();
  await button(page, 'Borrar mi cuenta').click();
  await button(page, 'Borrar todo').click();
  await signedOut(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await sessionKeys(page)).toEqual([]);
});
test('asks for a new password by email', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Correo', { exact: true }).fill('prueba@example.invalid');
  await button(page, 'He olvidado mi contraseña').click();
  await expect(heading(page, 'Contraseña olvidada')).toBeVisible();
  await button(page, 'Enviar correo').click();
  await expect(page.getByRole('status')).toContainText('Si hay una cuenta con ese correo');
  await check(page, 'Contraseña olvidada');
  await widths(page);
});
/** What the session keeps on this device. */
function sessionKeys(page: Page) {
  return page.evaluate(() =>
    Object.keys(localStorage).filter((key) => /^(monjuaro-|firebase:authUser)/.test(key)),
  );
}
function navigate(page: Page, name: string) {
  return page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
}
test('says it is loading before the app starts and while the session is checked', async ({
  page,
}) => {
  const held: (() => void)[] = [];
  let hold = true;
  await page.route(/\/(main|chunk)-[^/]+\.js$/, async (route) => {
    if (hold) await new Promise<void>((resolve) => held.push(resolve));
    await route.fallback();
  });
  await page.goto('/', { waitUntil: 'commit' });
  await expect(page.getByText('Cargando…', { exact: true })).toBeVisible();
  hold = false;
  for (const release of held) release();
  await signedOut(page);
  await expect(page.getByText('Cargando…', { exact: true })).toHaveCount(0);
});
test('the published policy blocks other sites', async ({ context }) => {
  // A page without the shared fixture, which fails on the console error expected here.
  const page = await context.newPage();
  const policy = (await page.goto('/'))?.headers()['content-security-policy'];
  expect(policy).toContain("script-src 'self';");
  expect(policy).toContain(
    "connect-src 'self' https://example.invalid https://identitytoolkit.googleapis.com https://securetoken.googleapis.com;",
  );
  await expect(heading(page, 'Entrar')).toBeVisible();
  const result = await page.evaluate(async () => {
    const blocked = new Promise<string>((resolve) =>
      document.addEventListener(
        'securitypolicyviolation',
        (event) => resolve(event.effectiveDirective),
        { once: true },
      ),
    );
    await fetch('https://other.invalid/').catch(() => undefined);
    return blocked;
  });
  expect(result).toBe('connect-src');
});
test('sign out protects history and direct links', async ({ page }) => {
  await page.goto('/');
  await login(page);
  await expect(heading(page, 'Inicio')).toBeVisible();
  // Wait for each screen: a second click cancels a pending navigation, and going
  // back would then leave the app.
  await navigate(page, 'Diario');
  await expect(page).toHaveURL('/diario');
  await navigate(page, 'Inicio');
  await expect(page).toHaveURL('/');
  await button(page, 'Cerrar sesión').click();
  await signedOut(page);
  await page.goBack();
  await signedOut(page);
  await page.goto('/diario');
  await signedOut(page);
});
test('protected routes redirect before loading the screen', async ({ page }) => {
  // The shell can redirect a second time after a broken guard. A protected lazy
  // module must never load, even if the final URL looks correct.
  const scripts = () =>
    page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => name.endsWith('.js')),
    );
  await page.goto('/acceso');
  await signedOut(page);
  const publicScripts = await scripts();
  for (const path of [
    '/',
    '/diario',
    '/registrar',
    '/registrar/inyeccion',
    '/registrar/peso',
    '/registrar/medidas',
    '/cuerpo',
    '/tratamiento',
    '/tratamiento/pauta',
    '/tratamiento/fechas',
    '/sincronizacion/conflictos',
  ]) {
    await test.step(path, async () => {
      await page.goto(path);
      await signedOut(page);
      expect((await scripts()).filter((name) => !publicScripts.includes(name))).toEqual([]);
    });
  }
});
async function check(page: Page, title: string) {
  await test.step(title, async () => {
    await expect(heading(page, title)).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(
      violations.map((v) => [v.id, v.nodes.map((n) => n.html)]),
      title,
    ).toEqual([]);
  });
}
test('the navigation stays in place, and the account is at hand on Inicio', async ({ page }) => {
  await page.goto('/');
  await login(page);
  await expect(page.getByText('Apartados registrados cada día')).toBeVisible();
  const phone = page.viewportSize()!.width < 1024;
  if (phone) {
    const nav = page.getByRole('navigation');
    const before = await nav.boundingBox();
    await page.locator('main').evaluate((main) => main.scrollTo(0, main.scrollHeight));
    await page.evaluate(() => window.scrollTo(0, 5000));
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(await nav.boundingBox()).toEqual(before);
    await page.locator('main').evaluate((main) => main.scrollTo(0, 0));
  }
  const account = page.getByRole('link', { name: 'Tu cuenta' });
  await expect(account).toBeInViewport();
  await account.click();
  await expect(heading(page, 'Tu cuenta')).toBeFocused();
  await expect(heading(page, 'Tu cuenta')).toHaveCSS('outline-style', 'none');
  await button(page, 'Cerrar sesión').click();
  await signedOut(page);
});
test('the time and its button never overlap', async ({ page }) => {
  await page.goto('/');
  await login(page);
  await expect(heading(page, 'Inicio')).toBeVisible();
  for (const path of ['inyeccion', 'peso']) {
    await page.goto('/registrar/' + path);
    await button(page, 'Otra fecha').click();
    const time = (await page.getByLabel('Hora', { exact: true }).boundingBox())!;
    const now = (await button(page, 'Ahora').boundingBox())!;
    expect(time.x + time.width <= now.x || time.y + time.height <= now.y).toBe(true);
  }
});
test('offers the planned dates of the prescription', async ({ page }) => {
  await page.goto('/');
  await login(page);
  await page.getByRole('link', { name: 'Añadir fechas previstas' }).click();
  await expect(button(page, 'Guardar 12 fechas')).toBeVisible();
  await expect(page.getByLabel('Pauta').first()).not.toHaveValue('');
  await check(page, 'Fechas previstas');
  await navigate(page, 'Inicio');
  await expect(heading(page, 'Inicio')).toBeVisible();
});
test('accessible sign-in and navigation', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto('/');
  await check(page, 'Entrar');
  await widths(page);
  await login(page);
  await check(page, 'Inicio');
  await widths(page);
  await navigate(page, 'Diario');
  await expect(button(page, 'Hoy')).toHaveAttribute('aria-pressed', 'true');
  await check(page, 'Diario');
  await widths(page);
  await button(page, 'Mes').click();
  await expect(page.getByRole('region', { name: 'Calendario del diario' })).toBeVisible();
  await check(page, 'Diario');
  await widths(page);
  await navigate(page, 'Registrar');
  await check(page, 'Registrar');
  await widths(page);
  for (const name of ['Inyección', 'Peso', 'Medidas']) {
    await page.getByRole('link', { name: new RegExp('^' + name) }).click();
    await check(page, name);
    await widths(page);
    await navigate(page, 'Registrar');
  }
  await navigate(page, 'Cuerpo');
  await check(page, 'Cuerpo');
  await widths(page);
  await navigate(page, 'Tratamiento');
  await check(page, 'Tratamiento');
  await widths(page);
  await page.getByRole('button', { name: /^(Nueva|Crear) pauta$/ }).click();
  await check(page, 'Pauta');
  await widths(page);
  await navigate(page, 'Tratamiento');
  await button(page, 'Fechas previstas').click();
  await check(page, 'Fechas previstas');
  await widths(page);
});

async function widths(page: Page) {
  const initial = page.viewportSize()!;
  for (const [width, scale] of [
    [320, 100],
    [360, 100],
    [768, 100],
    [1024, 100],
    [1280, 100],
    [360, 200],
  ]) {
    await page.setViewportSize({ width, height: initial.height });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size + '%';
    }, scale);
    expect(
      await page
        .locator('dialog[open]')
        .evaluateAll((dialogs) => dialogs.every((d) => d.scrollWidth <= d.clientWidth)),
      'dialog at ' + width + ' and ' + scale + '%',
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
      width + ' at ' + scale + '%',
    ).toBe(0);
  }
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize(initial);
}
test('loading, first offline read and pending injection', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => {
    const original = window.fetch;
    const gate = new Promise<void>((resolve) =>
      window.addEventListener('release-reads', () => resolve(), { once: true }),
    );
    window.fetch = async (input, init) => {
      if (/^https:\/\/example\.invalid\/rest\/v1\/(?!rpc\/open_account)/.test(String(input))) {
        await gate;
        if (document.documentElement.dataset['offline']) throw new TypeError('Network error');
      }
      return original(input, init);
    };
  });
  await page.goto('/');
  await login(page);
  await expect(
    page.locator('app-treatment-status').getByText('Cargando tus registros…'),
  ).toBeVisible();
  await check(page, 'Inicio');
  await widths(page);
  await page.evaluate(() => {
    document.documentElement.dataset['offline'] = 'yes';
    window.dispatchEvent(new Event('release-reads'));
  });
  await expect(
    page.locator('app-treatment-status').getByText('Sin conexión. Puede que falten registros.'),
  ).toBeVisible({
    timeout: 25000,
  });
  await expect(page.getByText(/Todavía no hay|No hay próximas|Ninguna zona medida/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Registrar inyección' })).toHaveCount(0);
  await check(page, 'Inicio');
  await widths(page);
  await navigate(page, 'Diario');
  await expect(page.getByText('Hace falta conexión para abrir el diario.')).toBeVisible();
  await expect(page.locator('app-section-tile,app-week-strip')).toHaveCount(0);
  await check(page, 'Diario');
  await widths(page);
  await navigate(page, 'Inicio');
  await page.getByRole('link', { name: 'Registrar medidas' }).click();
  await expect(
    page.getByText('Hace falta conexión para comprobar las medidas de ese día.'),
  ).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
  await check(page, 'Medidas');
  await widths(page);
  await navigate(page, 'Tratamiento');
  await expect(
    page.getByText('Hace falta conexión para leer tu pauta antes de registrar.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /pauta|Fechas previstas/ })).toHaveCount(0);
  await navigate(page, 'Inicio');
  await page.evaluate(() => {
    delete document.documentElement.dataset['offline'];
    window.dispatchEvent(new Event('online'));
  });
  await page.getByRole('link', { name: 'Registrar inyección' }).click();
  await button(page, 'Ahora').click();
  await button(page, 'Brazo').click();
  await button(page, 'Lado izquierdo').click();
  await widths(page);
  await page.evaluate(() => (document.documentElement.dataset['offline'] = 'yes'));
  await button(page, 'Guardar').click();
  await expect(page.getByText('Guardado en este dispositivo. Pendiente de enviar.')).toBeVisible({
    timeout: 25000,
  });
  await check(page, 'Tratamiento');
  await widths(page);
  await navigate(page, 'Inicio');
  await expect(page.getByText('Día 1', { exact: true })).toBeVisible();
  await navigate(page, 'Diario');
  await button(page, 'Mes').click();
  await expect(page.getByRole('button', { name: /hoy, día de inyección/ })).toBeVisible();
});

test('keep a pending change, then explicitly delete it before signing out', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      if (
        String(input).startsWith('https://example.invalid/rest/v1/administration') &&
        init?.method === 'POST'
      )
        throw new TypeError('Network error');
      return original(input, init);
    };
  });
  await page.goto('/');
  await login(page);
  await page.getByRole('link', { name: 'Registrar inyección' }).click();
  await button(page, 'Ahora').click();
  await button(page, 'Brazo').click();
  await button(page, 'Lado izquierdo').click();
  await button(page, 'Guardar').click();
  await expect(page.getByText('Guardado en este dispositivo. Pendiente de enviar.')).toBeVisible({
    timeout: 25000,
  });
  await navigate(page, 'Inicio');
  const count = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open('monjuaro-outbox-00000000-0000-4000-8000-000000000001');
          request.onerror = () => reject(request.error);
          request.onupgradeneeded = () => request.transaction?.abort();
          request.onsuccess = () => {
            const db = request.result;
            const entries = db.transaction('entries').objectStore('entries').count();
            entries.onsuccess = () => resolve(entries.result);
            entries.onerror = () => reject(entries.error);
            db.close();
          };
        }),
    );
  const title = 'Hay 1 cambio sin enviar';
  const remove = button(page, 'Borrar los cambios y cerrar sesión');
  await button(page, 'Cerrar sesión').click();
  await expect(heading(page, title)).toBeFocused();
  await check(page, title);
  await widths(page);
  await button(page, 'Seguir con la sesión abierta').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await count()).toBe(1);
  expect(await sessionKeys(page)).toHaveLength(2);
  await button(page, 'Cerrar sesión').click();
  await expect(heading(page, title)).toBeFocused();
  await page.reload();
  await button(page, 'Cerrar sesión').click();
  await remove.click();
  await expect(heading(page, title)).toBeFocused();
  await expect(remove).toBeDisabled();
  await check(page, title);
  await widths(page);
  await page.getByLabel('Escribe BORRAR para confirmar').fill(' borrar ');
  await remove.click();
  await signedOut(page);
  expect(await count()).toBe(0);
  expect(await sessionKeys(page)).toEqual([]);
});

test('a pending weigh-in is visible in Cuerpo and Inicio', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto('/');
  await login(page);
  await expect(page.getByText('70,5 kg', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Registrar peso' }).click();
  await button(page, 'Ahora').click();
  await button(page, 'Solo peso').click();
  await button(page, 'Báscula del gimnasio').click();
  await page.getByLabel('Peso (kg)').fill('71,25');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rest/v1/body_reading*', async (route) => {
    if (route.request().method() === 'POST') await gate;
    await route.fallback();
  });
  try {
    await button(page, 'Guardar').click();
    await expect(page.getByText('Guardado en este dispositivo.', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Guardado en este dispositivo. Pendiente de enviar.'),
    ).toBeVisible();
    await expect(
      page.getByRole('img', { name: /Evolución del peso, 2 puntos.*71,25 kg/ }),
    ).toBeVisible();
    await check(page, 'Cuerpo');
    await widths(page);
    await navigate(page, 'Inicio');
    await expect(page.getByText('71,25 kg', { exact: true })).toBeVisible();
  } finally {
    release();
  }
  await navigate(page, 'Cuerpo');
  await expect(page.getByText(/Pendiente de enviar/)).toHaveCount(0);
  await expect(heading(page, '71,25 kg')).toBeVisible();
});
test('a failed measurement read leaves weight and treatment available', async ({ page }) => {
  await page.route('**/rest/v1/measurement_value*', (route) =>
    route.fulfill({ json: [{ id: 'invalid' }] }),
  );
  await page.goto('/');
  await login(page);
  await expect(page.getByText('No se han podido leer tus registros.')).toBeVisible();
  await expect(page.getByText('70,5 kg', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Registrar inyección' })).toBeVisible();
  await expect(page.getByText(/Ninguna zona medida|Últimas medidas/)).toHaveCount(0);
  await navigate(page, 'Cuerpo');
  await expect(page.getByText('No se han podido leer tus registros.')).toBeVisible();
  await expect(page.getByText('Sin registrar')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /Evolución del peso/ })).toBeVisible();
  await expect(heading(page, 'Evolución de las medidas')).toHaveCount(0);
  await button(page, 'Registrar medidas').click();
  await expect(page.getByText('No se han podido leer tus registros.')).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
});
test('failed weight read leaves treatment available', async ({ page }) => {
  await page.route('**/rest/v1/body_reading*', (route) =>
    route.fulfill({ json: [{ id: 'invalid' }] }),
  );
  await page.goto('/');
  await login(page);
  await expect(page.getByText('No se han podido leer tus registros.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Registrar inyección' })).toBeVisible();
  await navigate(page, 'Cuerpo');
  await expect(page.getByText('No se han podido leer tus registros.')).toBeVisible();
  await expect(page.getByText('Todavía no hay pesajes.')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /Evolución de las medidas/ })).toBeVisible();
  await expect(heading(page, 'Evolución del peso')).toHaveCount(0);
  await check(page, 'Cuerpo');
  await widths(page);
});
test('failed treatment read leaves weight available', async ({ page }) => {
  await page.route('**/rest/v1/prescription*', (route) =>
    route.fulfill({ json: [{ id: 'invalid' }] }),
  );
  await page.goto('/');
  await login(page);
  await expect(page.getByText('No se han podido leer tus registros.')).toBeVisible();
  await expect(page.getByText('70,5 kg', { exact: true })).toBeVisible();
});

test.describe('version selection', () => {
  test.use({ conflict: true });
  test('opens two conflicts from Inicio and keeps the server rows', async ({ page }) => {
    test.setTimeout(90000);
    await page.goto('/');
    await login(page);
    await navigate(page, 'Tratamiento');
    await button(page, 'Corregir').click();
    await page.locator('textarea').fill('Mi corrección');
    await button(page, 'Guardar').click();
    await expect(page.getByText('Dos versiones, elige una').first()).toBeVisible();
    await navigate(page, 'Cuerpo');
    await page.getByRole('button', { name: /^Editar / }).click();
    await page.locator('#notes').fill('Otro pesaje');
    await button(page, 'Guardar').click();
    await expect(page.getByText('Dos versiones, elige una')).toBeVisible();
    await navigate(page, 'Inicio');
    await expect(page.getByText('Hay 2 registros con dos versiones.')).toBeVisible();
    await page.getByRole('link', { name: 'Elegir versión' }).click();
    await expect(page).toHaveURL('/sincronizacion/conflictos');
    await expect(page.getByRole('article')).toHaveCount(2);
    await check(page, 'Elegir versión');
    await widths(page);
    const articles = page.getByRole('article');
    await button(page, 'Quedarme con lo del servidor').first().click();
    await expect(button(page, 'Volver')).toBeFocused();
    await widths(page);
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations.map((v) => v.id),
    ).toEqual([]);
    await button(page, 'Descartar mi cambio').click();
    await expect(articles).toHaveCount(1);
    await expect(articles.locator('h2')).toBeFocused();
    await button(page, 'Quedarme con lo del servidor').click();
    await button(page, 'Descartar mi cambio').click();
    await expect(page.getByText('No hay ningún registro con dos versiones.')).toBeFocused();
    await navigate(page, 'Inicio');
    await expect(page.getByRole('link', { name: 'Elegir versión' })).toHaveCount(0);
  });

  test('refreshes an open conflict when another tab resolves it', async ({ page, context }) => {
    await page.goto('/');
    await login(page);
    await navigate(page, 'Tratamiento');
    await button(page, 'Corregir').click();
    await page.locator('textarea').fill('Mi corrección');
    await button(page, 'Guardar').click();
    await page.getByText('Dos versiones, elige una').first().click();
    await button(page, 'Quedarme con lo del servidor').click();
    await expect(button(page, 'Volver')).toBeFocused();
    const other = await context.newPage();
    await other.goto('/');
    await expect(other.getByText('Hay 1 registro con dos versiones.')).toBeVisible();
    await other.getByRole('link', { name: 'Elegir versión' }).click();
    await button(other, 'Quedarme con lo del servidor').click();
    await button(other, 'Descartar mi cambio').click();
    await expect(page.getByText('Este registro ya estaba resuelto.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('No hay ningún registro con dos versiones.')).toBeVisible();
  });
});

test('a pending measurement reaches Cuerpo and Inicio and then syncs', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto('/');
  await login(page);
  await expect(page.getByText('Cintura · 78,5 cm')).toBeVisible();
  await page.getByRole('link', { name: 'Registrar medidas' }).click();
  await button(page, 'Hoy').click();
  await page.getByLabel('Brazo izquierdo (cm)').fill('27,3');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rest/v1/measurement_value*', async (route) => {
    if (route.request().method() === 'POST') await gate;
    await route.fallback();
  });
  const history = page.getByLabel('Historial de Brazo izquierdo');
  try {
    await button(page, 'Guardar').click();
    await expect(page.getByText('Guardado en este dispositivo.', { exact: true })).toBeVisible();
    await history.click();
    await expect(
      page.getByText('Guardado en este dispositivo. Pendiente de enviar.'),
    ).toBeVisible();
    await check(page, 'Cuerpo');
    await widths(page);
    await navigate(page, 'Inicio');
    await expect(page.getByText('Brazo izquierdo · 27,3 cm')).toBeVisible();
  } finally {
    release();
  }
  await navigate(page, 'Cuerpo');
  await history.click();
  await expect(page.getByText(/Pendiente de enviar/)).toHaveCount(0);
  await expect(page.getByText(/27,3 cm el/)).toBeVisible();
});

test('diary autosaves a section on this device and updates the week', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      if (
        String(input).startsWith('https://example.invalid/rest/v1/diary_') &&
        init?.method === 'POST'
      )
        throw new TypeError('Network error');
      return original(input, init);
    };
  });
  await page.goto('/');
  await login(page);
  await navigate(page, 'Diario');
  await page.getByRole('button', { name: /^Energía y descanso/ }).click();
  await button(page, 'Media hora más').focus();
  await button(page, 'Media hora más').press('Enter');
  await expect(page.locator('app-section-editor [aria-live=polite]')).toHaveText(
    'Guardado en este dispositivo.',
  );
  await expect(button(page, 'Media hora más')).toBeFocused();
  await check(page, 'Diario');
  await widths(page);
  await button(page, 'Hecho').click();
  await expect(page.locator('app-section-tile').first()).toContainText('Pendiente de enviar');
  await check(page, 'Diario');
  await widths(page);
  await navigate(page, 'Inicio');
  await expect(page.getByText('1 de 7 apartados registrados')).toBeVisible();
});

for (const chartCount of [2, 12, 150]) {
  test.describe('body charts with ' + chartCount + ' points', () => {
    test.use({ chartCount });
    test('reads both charts and changes zone, period and selection', async ({ page }) => {
      test.setTimeout(chartCount === 150 ? 180000 : 90000);
      await page.goto('/');
      await login(page);
      await navigate(page, 'Cuerpo');
      const chart = page.getByRole('region', { name: 'Evolución de las medidas' });
      const zone = page.getByLabel('Zona', { exact: true });
      await expect(chart).toBeVisible({ timeout: 25000 });
      await expect(zone).toHaveValue('chest');
      await expect(chart.getByRole('img')).toHaveAccessibleName(
        new RegExp('Pecho, ' + chartCount + ' puntos'),
      );
      await expect(page.locator('app-line-chart svg[role=img]')).toHaveCount(2);
      await check(page, 'Cuerpo');
      // In a dense series the second point can be less than two pixels away.
      const firstMarker = chart.getByRole('img').locator('circle.hollow');
      await firstMarker.scrollIntoViewIfNeeded();
      if (page.viewportSize()!.width < 1024) await firstMarker.tap();
      else await firstMarker.hover();
      await expect(chart.getByRole('button', { name: 'Anterior' })).toBeDisabled();
      await expect(chart.locator('[aria-live=polite]')).toBeEmpty();
      await zone.selectOption('waist');
      await expect(zone).toHaveValue('waist');
      await expect(chart.getByRole('img')).toHaveAccessibleName(/Cintura/, { timeout: 25000 });
      const previous = chart.getByRole('button', { name: 'Anterior' });
      const next = chart.getByRole('button', { name: 'Siguiente' });
      await expect(next).toBeDisabled();
      await previous.press('Enter');
      await expect(next).toBeEnabled();
      await expect(chart.locator('[aria-live=polite]')).toContainText('cm');
      await next.press('Space');
      await expect(next).toBeDisabled();
      await previous.press('Space');
      await button(page, '1 mes').click();
      await expect(next).toBeDisabled();
      if (chartCount === 150) {
        await expect(page.locator('app-line-chart .legend')).toHaveCount(0);
      }
      await button(page, 'Todo').click();
      if (chartCount === 150) {
        await expect(page.locator('app-line-chart circle')).toHaveCount(4);
      }
      await widths(page);
    });
  });
}
