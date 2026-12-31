import { expect, test as base } from '@playwright/test';
import { test } from './auth';

test('installed app opens offline', async ({ page, context }) => {
  await page.goto('/');
  const enter = page.getByRole('heading', { name: 'Entrar' });
  await expect(enter).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Angular fills its caches during initialization, after worker activation.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.reload();
  await expect(enter).toBeVisible();
  await context.setOffline(true);
  const response = await page.goto('/');
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(enter).toBeVisible();
});

// The shared `test` fails on console errors, and the refused request is one.
base(
  'a browser that already had the app reaches the sign-in service',
  async ({ page, context }) => {
    const account = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup';
    const call = () => page.evaluate((url) => fetch(url).then((answer) => answer.status), account);
    await context.route(account, (route) =>
      route.fulfill({ json: {}, headers: { 'access-control-allow-origin': '*' } }),
    );
    // The worker of an earlier version, installed when the policy did not allow this server.
    await context.route('**/ngsw-worker.js', async (route) => {
      const response = await route.fetch();
      const policy = "default-src 'none'; script-src 'self'; connect-src 'self'";
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'content-security-policy': policy },
      });
    });
    await page.goto('/manifest.webmanifest');
    await page.evaluate(async () => {
      const taken = new Promise((done) =>
        navigator.serviceWorker.addEventListener('controllerchange', done, { once: true }),
      );
      await navigator.serviceWorker.register('/ngsw-worker.js');
      if (!navigator.serviceWorker.controller) await taken;
    });
    expect(await call()).toBe(504);

    await page.goto('/');
    await page.waitForFunction(() =>
      navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js'),
    );
    expect(await call()).toBe(200);
  },
);
