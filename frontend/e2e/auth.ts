import { createHash } from 'node:crypto';
import { test as base, expect } from '@playwright/test';

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'prueba@example.invalid',
  app_metadata: { provider: 'google', providers: ['google'] },
};
function encode(data: object) {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}
function session() {
  const timestamp = Math.floor(Date.now() / 1000);
  const claims = {
    sub: user.id,
    exp: timestamp + 3600,
    aal: 'aal1',
    amr: [{ method: 'oauth', timestamp }],
  };
  return {
    user,
    token_type: 'bearer',
    expires_in: 3600,
    refresh_token: 'fake-refresh',
    access_token: [
      encode({ alg: 'HS256', typ: 'JWT' }),
      encode(claims),
      encode({ fake: true }),
    ].join('.'),
  };
}

export const test = base.extend<{ conflict: boolean; rejection: 'account' | 'code' | null }>({
  rejection: null,
  conflict: false,
  page: async ({ page, context, baseURL, rejection, conflict }, use) => {
    const errors: string[] = [];
    const rejected = new Set<string>();
    const tables: Record<string, object[]> = {
      prescription: [
        {
          id: '00000000-0000-4000-8000-000000000002',
          version: 1,
          medication: 'Medicamento de ejemplo',
          dose_mg: 1,
          interval_days: 7,
          starts_on: '2020-01-01',
          ends_on: null,
          prescribed_by: null,
          notes: null,
        },
      ],
      planned_dose: [
        {
          id: '00000000-0000-4000-8000-000000000003',
          version: 1,
          prescription_id: '00000000-0000-4000-8000-000000000002',
          planned_on: '2020-01-01',
          source: 'manual',
          status: 'planned',
          notes: null,
        },
      ],
      diary_day: [
        {
          id: '00000000-0000-4000-8000-000000000008',
          local_date: '2020-01-02',
          version: 1,
          mood: 4,
        },
      ],
      diary_section: [
        {
          id: '00000000-0000-4000-8000-000000000009',
          day_id: '00000000-0000-4000-8000-000000000008',
          section: 'pain',
          state: 'recorded',
          version: 1,
        },
      ],
      diary_symptom: [
        {
          id: '00000000-0000-4000-8000-000000000010',
          day_id: '00000000-0000-4000-8000-000000000008',
          category: 'pain',
          kind: 'joint',
          intensity: '1',
          version: 1,
        },
      ],
      administration: [],
      device: [
        {
          id: '00000000-0000-4000-8000-000000000004',
          version: 1,
          kind: 'gym_scale',
          active: true,
          name: 'Báscula del gimnasio',
          created_at: '2020-01-01T10:00:00Z',
        },
      ],
      measurement_zone: [
        {
          id: '00000000-0000-4000-8000-000000000006',
          version: 1,
          name: 'Cintura',
          side: 'none',
          view: 'front',
          sort_order: 3,
          tape_instructions: null,
          active: true,
        },
      ],
      measurement_value: [
        {
          id: '00000000-0000-4000-8000-000000000007',
          version: 1,
          zone_id: '00000000-0000-4000-8000-000000000006',
          session_id: null,
          measured_on: '2020-01-03',
          value_cm: '78.5',
          is_historical: false,
        },
      ],
      body_reading: [
        {
          id: '00000000-0000-4000-8000-000000000005',
          version: 1,
          device_id: '00000000-0000-4000-8000-000000000004',
          measured_at: '2020-01-02T10:00:34+00:00',
          method: 'weight_only',
          weight_kg: '70.50',
          fat_pct: null,
          muscle_kg: null,
          water_pct: null,
          visceral_fat: null,
          is_historical: false,
          is_repeat: false,
          notes: null,
        },
      ],
    };
    let signedIn = false;
    let challenge = '';
    let bearer = '';
    context.on('weberror', (error) => errors.push(String(error.error())));
    context.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (
        /^Failed to load resource: the server responded with a status of 400\b/.test(
          message.text(),
        ) &&
        rejected.delete(message.location().url)
      )
        return;
      errors.push(message.location().url + ' ' + message.text());
    });
    await context.routeWebSocket('**/*', (socket) => {
      const url = new URL(socket.url());
      if (url.hostname === 'localhost') socket.connectToServer();
      else {
        errors.push('Unexpected WebSocket: ' + url.origin + url.pathname);
        void socket.close();
      }
    });
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === baseURL) return route.continue();
      if (url.origin === 'https://example.invalid') {
        if (
          signedIn &&
          conflict &&
          request.method() === 'POST' &&
          url.pathname === '/rest/v1/rpc/save_change'
        ) {
          const { table_name, id } = request.postDataJSON();
          const rows = tables[table_name];
          const index = rows.findIndex((row) => 'id' in row && row.id === id);
          if (index >= 0) {
            const row = { ...rows[index], version: 2, notes: 'Otra nota' };
            rows[index] = row;
            return route.fulfill({ json: { status: 'conflict', row, parent: null } });
          }
        }
        const table = url.pathname.match(
          /^\/rest\/v1\/(prescription|planned_dose|administration|device|body_reading|measurement_zone|measurement_value|diary_day|diary_section|diary_symptom)$/,
        )?.[1];
        // As in Supabase, an issued token still reads until it expires. A read that crosses the
        // sign-out reply carries it; one made without a session does not and is reported.
        const issued = bearer && request.headers()['authorization'] === bearer;
        if ((signedIn || issued) && table && request.method() === 'GET')
          return route.fulfill({ json: tables[table] });
        if (
          signedIn &&
          (table?.startsWith('diary_') ||
            table === 'administration' ||
            table === 'body_reading' ||
            table === 'device' ||
            table === 'measurement_zone' ||
            table === 'measurement_value') &&
          request.method() === 'POST'
        ) {
          const row = { ...request.postDataJSON(), version: 1 };
          tables[table].push(row);
          return route.fulfill({ status: 201, json: [row] });
        }
        switch (request.method() + ' ' + url.pathname) {
          // The page Google would show. It sends the browser back as Supabase does. A script does
          // it because WebKit cannot fulfil a request with a redirect.
          case 'GET /auth/v1/authorize': {
            const query = url.searchParams;
            const back = new URL(query.get('redirect_to') ?? '');
            challenge = query.get('code_challenge') ?? '';
            if (
              query.get('provider') !== 'google' ||
              query.get('code_challenge_method') !== 's256' ||
              back.href !== baseURL + '/acceso'
            )
              break;
            if (rejection === 'account') {
              back.searchParams.set('error', 'access_denied');
              back.searchParams.set('error_code', 'signup_disabled');
              back.searchParams.set('error_description', 'Signups not allowed for this instance');
            } else back.searchParams.set('code', 'one-time-code');
            const target = JSON.stringify(back.href);
            return route.fulfill({
              contentType: 'text/html',
              body: '<!doctype html><script>location.replace(' + target + ')</script>',
            });
          }
          case 'POST /auth/v1/token': {
            const body = request.postDataJSON();
            const verifier = createHash('sha256').update(body.code_verifier ?? '');
            if (
              url.searchParams.get('grant_type') !== 'pkce' ||
              body.auth_code !== 'one-time-code' ||
              !challenge ||
              verifier.digest('base64url') !== challenge
            )
              break;
            challenge = '';
            if (rejection === 'code') {
              rejected.add(url.href);
              const error_code = 'flow_state_expired';
              return route.fulfill({ status: 400, json: { error_code, msg: error_code } });
            }
            signedIn = true;
            const opened = session();
            bearer = 'Bearer ' + opened.access_token;
            return route.fulfill({ json: opened });
          }
          case 'GET /auth/v1/user':
            if (signedIn) return route.fulfill({ json: user });
            break;
          case 'POST /auth/v1/logout':
            signedIn = false;
            return route.fulfill({ status: 204 });
        }
      }
      errors.push('Unexpected request: ' + url.origin + url.pathname);
      return route.abort();
    });
    await use(page);
    expect(errors).toEqual([]);
  },
});
