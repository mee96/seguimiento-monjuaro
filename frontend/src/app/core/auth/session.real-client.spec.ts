import { TestBed } from '@angular/core/testing';
import { MemoryStore, SESSION_STORE } from '../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { createSupabaseClient, SUPABASE_CLIENT } from '../supabase/supabase-client';
import {
  IS_ONLINE,
  NOW_SECONDS,
  SESSION_CHECK_TIMEOUT_MS,
  SessionService,
} from './session.service';

// The same cases as the offline tests of the session service, but with the real, pinned
// Supabase client instead of the fake one, so a change in how the library reports a failed
// refresh is noticed. Only fetch is replaced. Invented values only.
const NOW = Math.floor(Date.now() / 1000);

function b64(value: object): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function storeExpiredSession(store: MemoryStore): void {
  const claims = {
    sub: '00000000-0000-4000-8000-000000000001',
    aal: 'aal1',
    amr: [{ method: 'oauth', timestamp: NOW - 3600 }],
    exp: NOW - 60,
  };
  store.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.invalid-signature`,
      refresh_token: 'synthetic-refresh',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: NOW - 60,
      user: {
        id: claims.sub,
        aud: 'authenticated',
        app_metadata: {},
        user_metadata: {},
        created_at: '',
      },
    }),
  );
}

async function stateWith(fetchImpl: typeof fetch, online = true): Promise<string> {
  vi.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl);
  const store = new MemoryStore();
  storeExpiredSession(store);
  const client = createSupabaseClient(
    { url: 'https://example.invalid', anonKey: 'sb_publishable_synthetic' },
    store,
  );
  TestBed.configureTestingModule({
    providers: [
      { provide: SUPABASE_CLIENT, useValue: () => client },
      { provide: SESSION_STORE, useValue: store },
      { provide: NOW_SECONDS, useValue: () => NOW },
      { provide: SESSION_CHECK_TIMEOUT_MS, useValue: 300 },
      { provide: IS_ONLINE, useValue: () => online },
    ],
  });
  const service = TestBed.inject(SessionService);
  const state = await service.refresh();
  (await client).auth.stopAutoRefresh();
  service.ngOnDestroy();
  return state;
}

describe('SessionService with the real Supabase client and an expired access token', () => {
  afterEach(() => vi.restoreAllMocks());

  it('stays ready when the refresh keeps failing for lack of network', async () => {
    const failing = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await stateWith(failing)).toBe('ready');
  });

  it('stays ready at once when the browser knows it is offline', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await stateWith(fetchSpy, false)).toBe('ready');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('signs out when the server refuses the refresh token', async () => {
    const refused = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      );
    expect(await stateWith(refused)).toBe('signed-out');
  });
});
