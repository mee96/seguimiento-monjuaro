import { AuthRetryableFetchError, SupabaseClient } from '@supabase/supabase-js';
import { MemoryStore } from '../../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../../supabase/supabase-config';

export interface FakeMethod {
  readonly method: string;
  readonly timestamp: number;
}

export interface FakeAuthState {
  hasSession: boolean;
  level: 'aal1' | 'aal2' | null;
  methods: (FakeMethod | string)[];
  signInError: unknown;
  exchangeError: unknown;
  signOutError: unknown;
  signOutThrows: boolean;
  /** No network and an expired access token: the client cannot refresh it. */
  offline: boolean;
  /** The refresh token was refused by the server (for example after a global sign-out). */
  refreshRefused: unknown;
}

/**
 * Writes a stored session like the one supabase-js keeps, with an invented, unsigned token
 * that carries only the claims the offline check reads.
 */
export function storeFakeSession(
  store: MemoryStore,
  claims: { aal: string; amr: (FakeMethod | string)[] },
): void {
  const b64 = (o: object) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const token = `${b64({ alg: 'none' })}.${b64({ sub: 'synthetic-user', ...claims })}.`;
  store.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({ access_token: token, refresh_token: 'synthetic', expires_at: 1 }),
  );
}

/** A stand-in for supabase.auth with only the calls the session service makes. */
export function fakeSupabase(store: MemoryStore, initial: Partial<FakeAuthState> = {}) {
  const state: FakeAuthState = {
    hasSession: false,
    level: null,
    methods: [],
    signInError: null,
    exchangeError: null,
    signOutError: null,
    signOutThrows: false,
    offline: false,
    refreshRefused: null,
    ...initial,
  };
  const calls: string[] = [];
  let listener: (() => void) | null = null;
  const auth = {
    onAuthStateChange(cb: () => void) {
      listener = cb;
      return { data: { subscription: { unsubscribe: () => (listener = null) } } };
    },
    async getSession() {
      if (state.offline) {
        return {
          data: { session: null },
          error: new AuthRetryableFetchError('Failed to fetch', 0),
        };
      }
      if (state.refreshRefused) {
        return { data: { session: null }, error: state.refreshRefused };
      }
      return { data: { session: state.hasSession ? { access_token: 'fake' } : null }, error: null };
    },
    async signInWithOAuth(params: { provider: string; options: { redirectTo: string } }) {
      calls.push(`signIn:${params.provider}:${new URL(params.options.redirectTo).pathname}`);
      return { data: {}, error: state.signInError };
    },
    async exchangeCodeForSession(code: string) {
      calls.push(`exchange:${code}`);
      if (state.exchangeError) {
        return { data: { user: null, session: null }, error: state.exchangeError };
      }
      state.hasSession = true;
      state.level = 'aal1';
      state.methods = [{ method: 'oauth', timestamp: 1_800_000_000 }];
      storeFakeSession(store, { aal: 'aal1', amr: state.methods });
      return { data: {}, error: null };
    },
    async signOut(params: { scope: string }) {
      calls.push(`signOut:${params.scope}`);
      if (state.signOutThrows) {
        throw new Error('offline');
      }
      state.hasSession = false;
      return { error: state.signOutError };
    },
    mfa: {
      async getAuthenticatorAssuranceLevel() {
        return {
          data: {
            currentLevel: state.level,
            nextLevel: state.level,
            currentAuthenticationMethods: state.methods,
          },
          error: null,
        };
      },
    },
  };
  return {
    client: { auth } as unknown as SupabaseClient,
    state,
    calls,
    emit: () => listener?.(),
  };
}
