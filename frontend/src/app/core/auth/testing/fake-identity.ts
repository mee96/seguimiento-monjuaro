import { MemoryStore } from '../../supabase/session-storage';
import { AccountApi } from '../account-api';
import { AuthFailure } from '../auth-failure';
import { Identity, IDENTITY, IdentityUser } from '../identity';
import { ACCOUNT_KEY } from '../stored-session';

/** Writes which account this device is signed in to. Invented values. */
export function storeFakeSession(store: MemoryStore, account = 'synthetic-user'): void {
  store.setItem(ACCOUNT_KEY, JSON.stringify({ uid: `firebase-${account}`, account }));
}

export function fakeUser(account = 'synthetic-user'): IdentityUser {
  return {
    uid: `firebase-${account}`,
    name: 'Persona de ejemplo',
    email: 'prueba@example.invalid',
    signedInAt: Date.now(),
  };
}

export interface FakeAuthState {
  user: IdentityUser | null;
  /** Thrown by the sign-in, registration and password calls: { code: 'auth/…' }. */
  signInError: unknown;
  /** Thrown when a token is asked for. */
  tokenError: unknown;
  /** Thrown by the database when the account is opened. */
  openError: AuthFailure | null;
  deleteUserError: unknown;
}

/** Firebase and the account functions of the database, in memory. */
export function fakeIdentity(initial: Partial<FakeAuthState> = {}) {
  const state: FakeAuthState = {
    user: null,
    signInError: null,
    tokenError: null,
    openError: null,
    deleteUserError: null,
    ...initial,
  };
  const calls: string[] = [];
  let listener: (() => void) | null = null;
  const enter = async (call: string) => {
    calls.push(call);
    if (state.signInError) throw state.signInError;
    state.user = fakeUser();
  };
  const identity: Identity = {
    user: async () => state.user,
    async token(force) {
      if (force) calls.push('renew');
      if (state.tokenError) throw state.tokenError;
      return state.user && { uid: state.user.uid, token: `token-of-${state.user.uid}` };
    },
    onChange(next) {
      listener = next;
      return () => (listener = null);
    },
    signIn: (email) => enter(`password:${email}`),
    register: (name, email) => enter(`register:${name}:${email}`),
    signInWithGoogle: (idToken, nonce) => enter(`google:${idToken}:${nonce}`),
    async sendPasswordReset(email) {
      calls.push(`reset:${email}`);
      if (state.signInError) throw state.signInError;
    },
    async signOut() {
      calls.push('signOut');
      state.user = null;
    },
    async deleteUser(uid) {
      calls.push('deleteUser');
      if (state.user?.uid !== uid) throw new Error('another user');
      if (state.deleteUserError) throw state.deleteUserError;
      state.user = null;
    },
  };
  const api: Pick<AccountApi, 'open' | 'delete'> = {
    async open(token) {
      calls.push('open');
      if (state.openError) throw state.openError;
      return token.replace('token-of-firebase-', '');
    },
    async delete() {
      calls.push('delete');
    },
  };
  return {
    identity,
    api,
    state,
    calls,
    emit: () => listener?.(),
    providers: [
      { provide: IDENTITY, useValue: () => Promise.resolve(identity) },
      { provide: AccountApi, useValue: api },
    ],
  };
}
