import { test as base, expect } from '@playwright/test';

export const email = 'prueba@example.invalid';
export const password = 'invented-password';
export const code = '123456';
const user = {
  id: '00000000-0000-4000-8000-000000000001',
  email,
  factors: ['primary', 'backup'].map((id) => ({
    id,
    factor_type: 'totp',
    status: 'verified',
    friendly_name: id,
  })),
};
function encode(data: object) {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}
function session(verified: boolean) {
  const timestamp = Math.floor(Date.now() / 1000);
  const claims = {
    sub: user.id,
    exp: timestamp + 3600,
    aal: verified ? 'aal2' : 'aal1',
    amr: [{ method: verified ? 'totp' : 'password', timestamp }],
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

export const test = base.extend<{ rejection: 'password' | 'code' | null }>({
  rejection: null,
  page: async ({ page, context, baseURL, rejection }, use) => {
    const errors: string[] = [];
    const rejected = new Set<string>();
    let signedIn = false;
    let challenged = false;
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
      function reject(kind: 'password' | 'code') {
        if (rejection === kind) rejected.add(url.href);
        else errors.push('Unexpected rejection: ' + kind);
        const errorCode = kind === 'password' ? 'invalid_credentials' : 'mfa_verification_failed';
        return route.fulfill({ status: 400, json: { error_code: errorCode, msg: errorCode } });
      }
      if (url.origin === 'https://example.invalid') {
        switch (request.method() + ' ' + url.pathname) {
          case 'POST /auth/v1/token': {
            const body = request.postDataJSON();
            if (body.email !== email || body.password !== password) return reject('password');
            signedIn = true;
            return route.fulfill({ json: session(false) });
          }
          case 'GET /auth/v1/user':
            if (signedIn) return route.fulfill({ json: user });
            break;
          case 'POST /auth/v1/factors/primary/challenge':
            if (!signedIn) break;
            challenged = true;
            return route.fulfill({ json: { id: 'challenge' } });
          case 'POST /auth/v1/factors/primary/verify': {
            const body = request.postDataJSON();
            if (!challenged || body.challenge_id !== 'challenge') break;
            challenged = false;
            if (body.code !== code) return reject('code');
            return route.fulfill({ json: session(true) });
          }
          case 'POST /auth/v1/logout':
            signedIn = false;
            challenged = false;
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
