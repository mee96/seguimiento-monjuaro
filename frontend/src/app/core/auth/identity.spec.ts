import { TestBed } from '@angular/core/testing';
import { toAuthFailure } from './auth-failure';
import { IDENTITY } from './identity';

// The real, pinned Firebase library. Only fetch is replaced, so a change in how it calls the
// server or reports an error is noticed. The browser tests cover how it keeps the session.
const b64 = (value: object) =>
  btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function token() {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none' })}.${b64({ sub: 'uid', iat: now, exp: now + 3600 })}.x`;
}

it('signs in, asks for a new password and notices a session ended on the server', async () => {
  const requests: { url: string; body: string }[] = [];
  const answers: Record<string, [number, object]> = {
    'accounts:signInWithPassword': [
      200,
      { idToken: token(), refreshToken: 'refresh', expiresIn: '3600', localId: 'uid' },
    ],
    'accounts:lookup': [
      200,
      {
        users: [
          { localId: 'uid', email: 'a@example.test', lastLoginAt: '1700000000000', createdAt: '1' },
        ],
      },
    ],
    'accounts:sendOobCode': [200, { email: 'a@example.test' }],
    token: [400, { error: { code: 400, message: 'TOKEN_EXPIRED' } }],
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    requests.push({ url: url.origin + url.pathname, body: String(init?.body) });
    const [status, body] = answers[url.pathname.split('/').pop()!];
    return new Response(JSON.stringify(body), { status });
  });
  const identity = await TestBed.inject(IDENTITY)();
  expect(await identity.user()).toBeNull();

  await identity.signIn('a@example.test', 'Synthetic-1');
  expect(await identity.user()).toEqual({
    uid: 'uid',
    name: null,
    email: 'a@example.test',
    signedInAt: 1700000000000,
  });
  await identity.sendPasswordReset('a@example.test');
  expect(requests.at(-1)?.body).toContain('PASSWORD_RESET');

  // Only the two addresses that the content policy allows.
  const origins = new Set(requests.map(({ url }) => new URL(url).origin));
  expect([...origins]).toEqual(['https://identitytoolkit.googleapis.com']);

  // The session was ended on the server.
  const error = await identity.token(true).catch((e: unknown) => e);
  expect(requests.at(-1)?.url).toBe('https://securetoken.googleapis.com/v1/token');
  expect(toAuthFailure(error).kind).toBe('sign-in-again');
  expect(await identity.user()).toBeNull();
  vi.restoreAllMocks();
});
