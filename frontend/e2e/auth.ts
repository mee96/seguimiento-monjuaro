import { createHash } from 'node:crypto';
import { test as base, expect } from '@playwright/test';

const account = '00000000-0000-4000-8000-000000000001';
const user = { localId: 'firebase-uid', email: 'prueba@example.invalid', displayName: 'Persona' };
const FIREBASE = 'https://identitytoolkit.googleapis.com/v1/';
function encode(data: object) {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}
function session() {
  const iat = Math.floor(Date.now() / 1000);
  const idToken = [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode({ sub: user.localId, iat, exp: iat + 3600 }),
    encode({ fake: true }),
  ].join('.');
  return { ...user, idToken, refreshToken: 'fake-refresh', expiresIn: '3600' };
}

export const test = base.extend<{
  chartCount: number;
  conflict: boolean;
  rejection: 'account' | 'token' | null;
}>({
  chartCount: 0,
  rejection: null,
  conflict: false,
  page: async ({ page, context, baseURL, rejection, conflict, chartCount }, use) => {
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
    if (chartCount) {
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
      const days = Array.from({ length: chartCount }, (_, i) =>
        new Date(Date.parse(today) - (chartCount - i) * 86400000).toISOString().slice(0, 10),
      );
      const chest = crypto.randomUUID();
      tables.measurement_zone.push({
        ...tables.measurement_zone[0],
        name: 'Pecho',
        id: chest,
        sort_order: 2,
      });
      tables.body_reading = days.map((day, i) => ({
        ...tables.body_reading[0],
        id: crypto.randomUUID(),
        measured_at: day + 'T10:00:00Z',
        weight_kg: 81 + (i % 7) / 10,
        is_historical: i === 0,
      }));
      tables.measurement_value = days.flatMap((day, i) =>
        [chest, '00000000-0000-4000-8000-000000000006'].map((zone_id) => ({
          ...tables.measurement_value[0],
          id: crypto.randomUUID(),
          zone_id,
          measured_on: day,
          value_cm: (zone_id === chest ? 101 : 83) + (i % 5) / 10,
          is_historical: i === 0,
        })),
      );
    }
    let signedIn = false;
    let known = false;
    let sentNonce = '';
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
        const own = request.headers()['authorization'] === bearer;
        if (request.method() === 'POST' && bearer && own) {
          if (url.pathname === '/rest/v1/rpc/open_account') return route.fulfill({ json: account });
          if (url.pathname === '/rest/v1/rpc/delete_account') {
            for (const table of Object.keys(tables)) tables[table] = [];
            return route.fulfill({ status: 204 });
          }
        }
      }
      // The page Google would show. It sends the browser back as Google does. A script does it
      // because WebKit cannot fulfil a request with a redirect.
      if (url.origin + url.pathname === 'https://accounts.google.com/o/oauth2/v2/auth') {
        const query = url.searchParams;
        sentNonce = query.get('nonce') ?? '';
        if (
          query.get('response_type') === 'id_token' &&
          query.get('redirect_uri') === baseURL + '/acceso' &&
          sentNonce
        ) {
          const answer = new URLSearchParams({ state: query.get('state') ?? '' });
          if (rejection === 'account') answer.set('error', 'access_denied');
          else answer.set('id_token', 'google-token');
          const target = JSON.stringify(baseURL + '/acceso#' + answer);
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><script>location.replace(' + target + ')</script>',
          });
        }
      }
      if (url.href.startsWith(FIREBASE)) {
        // The browser asks first whether this site may call another one.
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const refuse = (message: string) => {
          rejected.add(url.href);
          return route.fulfill({
            status: 400,
            headers,
            json: { error: { code: 400, message, errors: [] } },
          });
        };
        const open = () => {
          signedIn = true;
          const opened = session();
          bearer = 'Bearer ' + opened.idToken;
          return route.fulfill({ headers, json: opened });
        };
        const body = request.postDataJSON();
        switch (url.pathname.split(':').pop()) {
          case 'signInWithPassword':
            if (body.email === user.email && body.password === 'Synthetic-1') return open();
            return refuse('INVALID_LOGIN_CREDENTIALS');
          case 'signUp':
            if (known) return refuse('EMAIL_EXISTS');
            known = true;
            return open();
          case 'signInWithIdp': {
            const sent = new URLSearchParams(body.postBody);
            const nonce = createHash('sha256').update(sent.get('nonce') ?? '');
            if (rejection === 'token') return refuse('INVALID_IDP_RESPONSE : private text');
            if (
              sent.get('id_token') === 'google-token' &&
              sent.get('providerId') === 'google.com' &&
              nonce.digest('hex') === sentNonce
            )
              return open();
            break;
          }
          case 'lookup': {
            const lastLoginAt = String(Date.now());
            return route.fulfill({
              headers,
              json: { users: [{ ...user, lastLoginAt, createdAt: lastLoginAt }] },
            });
          }
          case 'update':
            return route.fulfill({ headers, json: { ...user, displayName: body.displayName } });
          case 'sendOobCode':
            return route.fulfill({ headers, json: { email: body.email } });
          case 'delete':
            signedIn = false;
            return route.fulfill({ headers, json: {} });
        }
      }
      errors.push('Unexpected request: ' + url.origin + url.pathname);
      return route.abort();
    });
    await use(page);
    expect(errors).toEqual([]);
  },
});
