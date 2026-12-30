import { defineConfig } from '@playwright/test';

const baseURL = 'http://localhost:4173';

export default defineConfig({
  testDir: './e2e',
  retries: 0,
  workers: 2,
  use: {
    baseURL,
    locale: 'es-ES',
    timezoneId: 'Europe/Madrid',
    reducedMotion: 'reduce',
  },
  webServer: {
    command:
      'node scripts/set-env.mjs && ng build --configuration production && node scripts/set-headers.mjs && node e2e/server.ts',
    env: { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'sb_publishable_fake' },
    url: baseURL,
    timeout: 120000,
  },
  projects: (['chromium', 'webkit'] as const).flatMap((browserName) =>
    [true, false].map((phone) => ({
      name: browserName + (phone ? '-phone' : '-desktop'),
      testIgnore: browserName === 'webkit' ? '**/offline.spec.ts' : [],
      use: {
        browserName,
        launchOptions:
          browserName === 'chromium' ? { executablePath: process.env.CHROMIUM_PATH } : {},
        viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 },
        isMobile: phone,
        hasTouch: phone,
      },
    })),
  ),
});
