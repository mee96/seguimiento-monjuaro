import { expect } from '@playwright/test';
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
