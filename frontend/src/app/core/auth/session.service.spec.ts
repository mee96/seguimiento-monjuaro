import { TestBed } from '@angular/core/testing';
import { AuthApiError } from '@supabase/supabase-js';
import { firstValueFrom } from 'rxjs';
import { MemoryStore, SESSION_STORE } from '../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { retryingLoader, SUPABASE_CLIENT } from '../supabase/supabase-client';
import { AuthFailure } from './auth-failure';
import { NOW_SECONDS, SESSION_CHECK_TIMEOUT_MS, SessionService } from './session.service';
import { fakeSupabase, FakeAuthState, storeFakeSession } from './testing/fake-supabase';
import { SIGN_IN_MAX_AGE_S } from './session-access';
import { SIGN_IN_CALLBACK, SignInCallback } from './sign-in-callback';

const NOW = 1_800_000_000;

function setup(
  initial: Partial<FakeAuthState> = {},
  prepare: (store: MemoryStore) => void = () => undefined,
  callback: SignInCallback | null = null,
) {
  const store = new MemoryStore();
  prepare(store);
  const fake = fakeSupabase(store, initial);
  TestBed.configureTestingModule({
    providers: [
      { provide: SUPABASE_CLIENT, useValue: () => Promise.resolve(fake.client) },
      { provide: SESSION_STORE, useValue: store },
      { provide: NOW_SECONDS, useValue: () => NOW },
      { provide: SIGN_IN_CALLBACK, useValue: callback },
    ],
  });
  return { service: TestBed.inject(SessionService), store, fake };
}

describe('SessionService', () => {
  it('starts as loading and settles as signed out without a session', async () => {
    const { service } = setup();
    expect(await service.refresh()).toBe('signed-out');
    expect(await firstValueFrom(service.state$)).toBe('signed-out');
  });

  it('is ready with a Google sign-in from the last 30 days, without aal2', async () => {
    const methods = [{ method: 'oauth', timestamp: NOW - SIGN_IN_MAX_AGE_S }];
    const { service } = setup({ hasSession: true, level: 'aal1', methods });
    expect(await service.refresh()).toBe('ready');
  });

  it('reports totp-expired when the Google sign-in is older than 30 days', async () => {
    const methods = [{ method: 'oauth', timestamp: NOW - SIGN_IN_MAX_AGE_S - 1 }];
    const { service } = setup({ hasSession: true, level: 'aal1', methods });
    expect(await service.refresh()).toBe('totp-expired');
  });

  it('does not accept a session opened with a password alone', async () => {
    const methods = [{ method: 'password', timestamp: NOW }];
    const { service } = setup({ hasSession: true, level: 'aal1', methods });
    expect(await service.refresh()).toBe('needs-totp');
  });

  it('reports totp-expired for an aal2 session whose TOTP is older than 30 days', async () => {
    const { service } = setup({
      hasSession: true,
      level: 'aal2',
      methods: [{ method: 'totp', timestamp: NOW - SIGN_IN_MAX_AGE_S - 1 }],
    });
    expect(await service.refresh()).toBe('totp-expired');
  });

  it('treats aal2 without a usable TOTP entry as needs-totp', async () => {
    const { service } = setup({ hasSession: true, level: 'aal2', methods: ['totp'] });
    expect(await service.refresh()).toBe('needs-totp');
  });

  it('updates the state when the client reports an auth change', async () => {
    const { service, fake } = setup();
    await service.refresh();
    fake.state.hasSession = true;
    fake.state.level = 'aal2';
    fake.state.methods = [{ method: 'totp', timestamp: NOW }];
    fake.emit();
    await new Promise((r) => setTimeout(r, 5));
    expect(service.state).toBe('ready');
  });

  it('asks Google to choose an account and come back to the sign-in screen', async () => {
    const { service, fake } = setup();
    const signIn = vi.spyOn(fake.client.auth, 'signInWithOAuth');
    await service.signInWithGoogle();
    expect(signIn).toHaveBeenCalledExactlyOnceWith({
      provider: 'google',
      options: {
        redirectTo: location.origin + '/acceso',
        queryParams: { prompt: 'select_account' },
      },
    });
  });

  it('does not leave the app without a network', async () => {
    const { service, fake } = setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(service.signInWithGoogle()).rejects.toEqual(new AuthFailure('network'));
    expect(fake.calls).toEqual([]);
    vi.restoreAllMocks();
  });

  it('maps a server error to a typed failure without its message', async () => {
    const { service } = setup({ signInError: new AuthApiError('secret detail', 429, 'x') });
    const failure = await service.signInWithGoogle().catch((e: unknown) => e);
    expect((failure as AuthFailure).kind).toBe('rate-limited');
    expect((failure as AuthFailure).message).not.toContain('secret detail');
  });

  describe('coming back from Google', () => {
    it('stays loading until the code is exchanged, then is ready', async () => {
      const { service, fake } = setup({}, undefined, { code: 'one-time' });
      const seen: string[] = [];
      service.state$.subscribe((state) => seen.push(state));
      expect(await service.refresh()).toBe('ready');
      expect(seen).toEqual(['loading', 'ready']);
      expect(fake.calls).toEqual(['exchange:one-time']);
      expect(service.takeSignInFailure()).toBeNull();
    });

    it('is signed out and says why, once, when the account has no access', async () => {
      const { service, fake } = setup({}, undefined, { failure: 'not-allowed' });
      expect(await service.refresh()).toBe('signed-out');
      expect(service.takeSignInFailure()).toBe('not-allowed');
      expect(service.takeSignInFailure()).toBeNull();
      expect(fake.calls).toEqual([]);
    });

    it('is signed out when the code is refused, without its message', async () => {
      const exchangeError = new AuthApiError('one-time is wrong', 400, 'bad_code_verifier');
      const { service } = setup({ exchangeError }, undefined, { code: 'one-time' });
      expect(await service.refresh()).toBe('signed-out');
      expect(service.takeSignInFailure()).toBe('unexpected');
    });

    it('keeps the session it had when an invented code is refused', async () => {
      const { service } = setup(
        {
          hasSession: true,
          level: 'aal1',
          methods: [{ method: 'oauth', timestamp: NOW }],
          exchangeError: new AuthApiError('no', 400, 'bad_code_verifier'),
        },
        undefined,
        { code: 'invented' },
      );
      expect(await service.refresh()).toBe('ready');
    });

    it('does not stay loading when the exchange never answers', async () => {
      TestBed.overrideProvider(SESSION_CHECK_TIMEOUT_MS, { useValue: 10 });
      const { service, fake } = setup({}, undefined, { code: 'one-time' });
      vi.spyOn(fake.client.auth, 'exchangeCodeForSession').mockReturnValue(
        new Promise(() => undefined),
      );
      expect(await service.refresh()).toBe('signed-out');
      expect(service.takeSignInFailure()).toBe('network');
    });
  });

  it('signs out on the server with scope local and leaves no session data behind', async () => {
    const { service, store, fake } = setup({}, undefined, { code: 'one-time' });
    await service.refresh();
    store.setItem(`${SESSION_STORAGE_KEY}-code-verifier`, 'x');
    store.setItem(`${SESSION_STORAGE_KEY}-user`, 'x');
    expect(await service.signOutLocal()).toEqual({ serverSignedOut: true });
    expect(fake.calls).toContain('signOut:local');
    expect(store.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(store.getItem(`${SESSION_STORAGE_KEY}-code-verifier`)).toBeNull();
    expect(store.getItem(`${SESSION_STORAGE_KEY}-user`)).toBeNull();
    expect(service.state).toBe('signed-out');
  });

  it('still clears the device when the server cannot be reached, and says so', async () => {
    const { service, store } = setup({ signOutThrows: true }, undefined, { code: 'one-time' });
    await service.refresh();
    expect(await service.signOutLocal()).toEqual({ serverSignedOut: false });
    expect(store.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('fails loudly if the storage keeps a session after sign-out', async () => {
    const store = new MemoryStore();
    const stubborn = {
      getItem: (k: string) => store.getItem(k) ?? (k === SESSION_STORAGE_KEY ? 'left' : null),
      setItem: (k: string, v: string) => store.setItem(k, v),
      removeItem: () => undefined,
    };
    const fake = fakeSupabase(store);
    TestBed.configureTestingModule({
      providers: [
        { provide: SUPABASE_CLIENT, useValue: () => Promise.resolve(fake.client) },
        { provide: SESSION_STORE, useValue: stubborn },
        { provide: NOW_SECONDS, useValue: () => NOW },
      ],
    });
    await expect(TestBed.inject(SessionService).signOutLocal()).rejects.toBeInstanceOf(AuthFailure);
  });

  describe('without a network and with an expired access token', () => {
    const fresh = { aal: 'aal1', amr: [{ method: 'oauth', timestamp: NOW - 3600 }] };

    it('stays ready with a sign-in from the last 30 days, instead of signing out', async () => {
      const { service, store } = setup({ offline: true }, (s) => storeFakeSession(s, fresh));
      expect(await service.refresh()).toBe('ready');
      expect(store.getItem(SESSION_STORAGE_KEY)).not.toBeNull();
    });

    it('still applies the 30-day rule to the stored session', async () => {
      const { service } = setup({ offline: true }, (s) =>
        storeFakeSession(s, {
          aal: 'aal1',
          amr: [{ method: 'oauth', timestamp: NOW - SIGN_IN_MAX_AGE_S - 1 }],
        }),
      );
      expect(await service.refresh()).toBe('totp-expired');
    });

    it('does not accept a stored session opened with a password', async () => {
      const { service } = setup({ offline: true }, (s) =>
        storeFakeSession(s, { aal: 'aal1', amr: [{ method: 'password', timestamp: NOW }] }),
      );
      expect(await service.refresh()).toBe('needs-totp');
    });

    it('is signed out when the stored value is not a session', async () => {
      const { service } = setup({ offline: true }, (s) =>
        s.setItem(SESSION_STORAGE_KEY, 'not json'),
      );
      expect(await service.refresh()).toBe('signed-out');
    });

    it('is signed out when nothing is stored', async () => {
      const { service } = setup({ offline: true });
      expect(await service.refresh()).toBe('signed-out');
    });

    it('signs out when the server refuses the refresh token, even with a stored session', async () => {
      const refused = new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found');
      const { service } = setup({ refreshRefused: refused }, (s) => storeFakeSession(s, fresh));
      expect(await service.refresh()).toBe('signed-out');
    });
  });

  it('decides from the stored session when the session check does not answer in time', async () => {
    const store = new MemoryStore();
    storeFakeSession(store, { aal: 'aal2', amr: [{ method: 'totp', timestamp: NOW }] });
    const fake = fakeSupabase(store, { hasSession: true, level: 'aal2' });
    vi.spyOn(fake.client.auth, 'getSession').mockReturnValue(new Promise(() => undefined));
    TestBed.configureTestingModule({
      providers: [
        { provide: SUPABASE_CLIENT, useValue: () => Promise.resolve(fake.client) },
        { provide: SESSION_STORE, useValue: store },
        { provide: NOW_SECONDS, useValue: () => NOW },
        { provide: SESSION_CHECK_TIMEOUT_MS, useValue: 10 },
      ],
    });
    expect(await TestBed.inject(SessionService).refresh()).toBe('ready');
  });

  it('checks the session with the server again when the network comes back', async () => {
    const { service, fake } = setup({ offline: true }, (s) =>
      storeFakeSession(s, { aal: 'aal2', amr: [{ method: 'totp', timestamp: NOW }] }),
    );
    expect(await service.refresh()).toBe('ready');
    fake.state.offline = false;
    fake.state.refreshRefused = new AuthApiError(
      'Invalid Refresh Token',
      400,
      'refresh_token_not_found',
    );
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(service.state).toBe('signed-out'));
  });

  describe('when the client library cannot be loaded', () => {
    function setupUnloadable(
      prepare: (store: MemoryStore) => void = () => undefined,
      load: () => Promise<unknown> = () =>
        Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
    ) {
      const store = new MemoryStore();
      prepare(store);
      TestBed.configureTestingModule({
        providers: [
          { provide: SUPABASE_CLIENT, useValue: retryingLoader(load) },
          { provide: SESSION_CHECK_TIMEOUT_MS, useValue: 20 },
          { provide: SESSION_STORE, useValue: store },
          { provide: NOW_SECONDS, useValue: () => NOW },
        ],
      });
      return TestBed.inject(SessionService);
    }

    it('decides from the stored session, as without a network', async () => {
      const service = setupUnloadable((s) =>
        storeFakeSession(s, { aal: 'aal2', amr: [{ method: 'totp', timestamp: NOW }] }),
      );
      expect(await service.refresh()).toBe('ready');
    });

    it('reports a network failure on sign-in, never the loader error', async () => {
      const service = setupUnloadable();
      await expect(service.signInWithGoogle()).rejects.toEqual(new AuthFailure('network'));
    });

    it('tries the library again on the next use once the network is back', async () => {
      const store = new MemoryStore();
      const fake = fakeSupabase(store);
      let attempts = 0;
      const service = setupUnloadable(undefined, () => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new TypeError('Failed to fetch dynamically imported module'))
          : Promise.resolve(fake.client);
      });
      await expect(service.signInWithGoogle()).rejects.toEqual(new AuthFailure('network'));
      await service.signInWithGoogle();
      expect(fake.calls).toEqual(['signIn:google:/acceso']);
      expect(attempts).toBe(2);
    });

    it('does not stay loading when loading the library never answers', async () => {
      const service = setupUnloadable(
        (s) => storeFakeSession(s, { aal: 'aal2', amr: [{ method: 'totp', timestamp: NOW }] }),
        () => new Promise(() => undefined),
      );
      expect(await service.refresh()).toBe('ready');
    });
  });
});
