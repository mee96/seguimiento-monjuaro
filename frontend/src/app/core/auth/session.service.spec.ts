import { TestBed } from '@angular/core/testing';
import { MemoryStore, SESSION_STORE } from '../supabase/session-storage';
import { AuthFailure } from './auth-failure';
import { FIREBASE_CONFIG, firebaseSessionKey } from './firebase-config';
import { GoogleAnswer, GoogleSignIn } from './google-sign-in';
import { IDENTITY } from './identity';
import { IS_ONLINE, SESSION_CHECK_TIMEOUT_MS, SessionService } from './session.service';
import { ACCOUNT_KEY, readStoredUserId } from './stored-session';
import { fakeIdentity, FakeAuthState, fakeUser, storeFakeSession } from './testing/fake-identity';

const UID = fakeUser().uid;
const NETWORK = { code: 'auth/network-request-failed' };

function setup(
  initial: Partial<FakeAuthState> = {},
  options: { stored?: boolean; answer?: GoogleAnswer; online?: boolean; load?: () => never } = {},
) {
  const store = new MemoryStore();
  if (options.stored) storeFakeSession(store);
  const fake = fakeIdentity(initial);
  const google = { take: () => options.answer ?? null, leave: vi.fn(async () => undefined) };
  const online = { value: options.online ?? true };
  TestBed.configureTestingModule({
    providers: [
      ...fake.providers,
      ...(options.load ? [{ provide: IDENTITY, useValue: async () => options.load!() }] : []),
      { provide: SESSION_STORE, useValue: store },
      { provide: GoogleSignIn, useValue: google },
      { provide: IS_ONLINE, useValue: () => online.value },
      { provide: SESSION_CHECK_TIMEOUT_MS, useValue: 50 },
    ],
  });
  return { service: TestBed.inject(SessionService), store, fake, google, online };
}

describe('SessionService', () => {
  it('starts as loading and settles as signed out without a session', async () => {
    const { service } = setup();
    expect(service.state).toBe('loading');
    expect(await service.refresh()).toBe('signed-out');
    expect(service.takeFailure()).toBeNull();
  });

  it('is ready with a session, without asking the database again', async () => {
    const { service, fake } = setup({ user: fakeUser() }, { stored: true });
    expect(await service.refresh()).toBe('ready');
    expect(fake.calls).toEqual([]);
  });

  it('signs in with a password and keeps only which account it is', async () => {
    const { service, fake, store } = setup();
    await service.signInWithPassword('user@example.test', 'Synthetic-1');
    expect(service.state).toBe('ready');
    expect(fake.calls[0]).toBe('password:user@example.test');
    expect(readStoredUserId(store)).toBe('synthetic-user');
    expect(store.getItem(ACCOUNT_KEY)).not.toMatch(/token|example|Synthetic/);
    expect(await service.credentials()).toEqual({
      userId: 'synthetic-user',
      token: 'token-of-firebase-synthetic-user',
    });
  });

  it('registers and is ready', async () => {
    const { service, fake } = setup();
    await service.register('Ejemplo', 'user@example.test', 'Synthetic-1');
    expect(service.state).toBe('ready');
    expect(fake.calls[0]).toBe('register:Ejemplo:user@example.test');
  });

  it('throws only a kind when the sign-in fails', async () => {
    const { service } = setup({ signInError: { code: 'auth/invalid-credential' } });
    await expect(service.signInWithPassword('a@example.test', 'x')).rejects.toEqual(
      new AuthFailure('invalid-credentials'),
    );
    expect(service.state).not.toBe('ready');
  });

  it('is not ready until the database says whose account it is, and tries again', async () => {
    const { service, fake } = setup({ openError: new AuthFailure('network') });
    await expect(service.signInWithPassword('a@example.test', 'x')).rejects.toEqual(
      new AuthFailure('network'),
    );
    expect(await service.refresh()).toBe('signed-out');
    expect(await service.credentials()).toBeNull();
    fake.state.openError = null;
    globalThis.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(service.state).toBe('ready'));
  });

  it('does not tell whether an address has an account when a password is forgotten', async () => {
    const { service, fake } = setup({ signInError: { code: 'auth/user-not-found' } });
    await service.sendPasswordReset('a@example.test');
    fake.state.signInError = NETWORK;
    await expect(service.sendPasswordReset('a@example.test')).rejects.toEqual(
      new AuthFailure('network'),
    );
  });

  describe('Google', () => {
    it('does not leave the app without a network', async () => {
      const { service, google, online } = setup();
      online.value = false;
      await expect(service.signInWithGoogle()).rejects.toEqual(new AuthFailure('network'));
      expect(google.leave).not.toHaveBeenCalled();
      online.value = true;
      await service.signInWithGoogle();
      expect(google.leave).toHaveBeenCalledTimes(1);
    });

    it('stays loading until the return is finished, then is ready', async () => {
      const { service, fake } = setup({}, { answer: { idToken: 'id', nonce: 'n' } });
      const seen: string[] = [];
      service.state$.subscribe((state) => seen.push(state));
      expect(await service.refresh()).toBe('ready');
      expect(seen).toEqual(['loading', 'ready']);
      expect(fake.calls[0]).toBe('google:id:n');
    });

    it('tells the database even when the device already knew the account', async () => {
      const { service, fake, store } = setup(
        { user: fakeUser() },
        { stored: true, answer: { idToken: 'id', nonce: 'n' } },
      );
      expect(await service.refresh()).toBe('ready');
      expect(fake.calls).toContain('open');
      expect(readStoredUserId(store)).toBe('synthetic-user');
    });

    it('says why it did not work, once', async () => {
      const { service } = setup({}, { answer: { failure: 'cancelled' } });
      expect(await service.refresh()).toBe('signed-out');
      expect(service.takeFailure()).toBe('cancelled');
      expect(service.takeFailure()).toBeNull();
    });

    it('keeps the session it had when an invented answer is refused', async () => {
      const { service } = setup(
        { user: fakeUser(), signInError: { code: 'auth/invalid-credential' } },
        { stored: true, answer: { idToken: 'invented', nonce: 'n' } },
      );
      expect(await service.refresh()).toBe('ready');
    });
  });

  it('closes the session of one account before opening the one of another', async () => {
    const { service, fake } = setup({ user: fakeUser() }, { stored: true });
    await service.refresh();
    const seen: string[] = [];
    service.state$.subscribe((state) => seen.push(state));
    fake.state.user = fakeUser('another');
    fake.emit();
    await vi.waitFor(() => expect(seen).toEqual(['ready', 'signed-out', 'ready']));
    expect((await service.credentials())?.userId).toBe('another');
  });

  it('never gives the token of one account with the id of another', async () => {
    const { service, fake } = setup({ user: fakeUser() }, { stored: true });
    await service.refresh();
    fake.state.user = fakeUser('another');
    expect(await service.credentials()).toBeNull();
  });

  describe('without a network', () => {
    it('stays ready with a stored account, even when the token cannot be renewed', async () => {
      const { service, online } = setup(
        { user: fakeUser(), tokenError: NETWORK },
        { stored: true, online: false },
      );
      expect(await service.refresh()).toBe('ready');
      online.value = true;
      expect(await service.refresh()).toBe('ready');
      await expect(service.credentials()).rejects.toEqual(NETWORK);
    });

    it('is signed out when nothing is stored', async () => {
      expect(await setup({}, { online: false }).service.refresh()).toBe('signed-out');
    });

    it('decides from the stored account when the library cannot be loaded or never answers', async () => {
      const failing = setup({}, { stored: true, load: () => assertFail() });
      expect(await failing.service.refresh()).toBe('ready');
      TestBed.resetTestingModule();
      const { service, fake } = setup({ user: fakeUser() }, { stored: true });
      vi.spyOn(fake.identity, 'token').mockReturnValue(new Promise(() => undefined));
      expect(await service.refresh()).toBe('ready');
    });
  });

  it('signs out when Firebase ends the session, and stays so without a network', async () => {
    const { service, online } = setup(
      { user: fakeUser(), tokenError: { code: 'auth/user-token-expired' } },
      { stored: true },
    );
    expect(await service.refresh()).toBe('signed-out');
    expect(service.takeFailure()).toBe('sign-in-again');
    online.value = false;
    expect(await service.refresh()).toBe('signed-out');
  });

  describe('when the server refuses a request', () => {
    it('renews the token and goes on if the account is still accepted', async () => {
      const { service, fake } = setup({ user: fakeUser() }, { stored: true });
      const [first, second] = await Promise.all([service.recheck(), service.recheck()]);
      expect([first, second]).toEqual(['ready', 'ready']);
      expect(fake.calls).toEqual(['renew', 'open']);
    });

    it('signs out if it is not', async () => {
      const { service, fake, store } = setup({ user: fakeUser() }, { stored: true });
      await service.refresh();
      fake.state.openError = new AuthFailure('sign-in-again');
      expect(await service.recheck()).toBe('signed-out');
      expect(store.getItem(ACCOUNT_KEY)).toBeNull();
      expect(fake.state.user).toBeNull();
    });

    it('keeps the session when the network is what fails', async () => {
      const { service } = setup({ user: fakeUser(), tokenError: NETWORK }, { stored: true });
      expect(await service.recheck()).toBe('ready');
    });
  });

  describe('signing out', () => {
    it('leaves no session data on the device, even if the library cannot be loaded', async () => {
      const { service, store } = setup({}, { stored: true, load: () => assertFail() });
      const key = firebaseSessionKey(TestBed.inject(FIREBASE_CONFIG));
      store.setItem(key, 'x');
      await service.signOutLocal();
      expect(store.getItem(key)).toBeNull();
      expect(store.getItem(ACCOUNT_KEY)).toBeNull();
      expect(service.state).toBe('signed-out');
    });

    it('fails loudly if the storage keeps it', async () => {
      const { service, store } = setup({ user: fakeUser() }, { stored: true });
      store.removeItem = () => undefined;
      await expect(service.signOutLocal()).rejects.toBeInstanceOf(AuthFailure);
    });
  });

  describe('deleting the account', () => {
    it('deletes the records, then this device, then the account, and signs out', async () => {
      const { service, fake } = setup({ user: fakeUser() }, { stored: true });
      await service.deleteAccount(UID, async () => void fake.calls.push('local'));
      expect(fake.calls).toEqual(['delete', 'local', 'deleteUser', 'signOut']);
      expect(service.state).toBe('signed-out');
    });

    it('asks to sign in again when that was minutes ago, and deletes nothing', async () => {
      const user = { ...fakeUser(), signedInAt: Date.now() - 5 * 60_000 };
      const { service, fake } = setup({ user }, { stored: true });
      const local = vi.fn();
      await expect(service.deleteAccount(UID, local)).rejects.toEqual(
        new AuthFailure('sign-in-again'),
      );
      expect(fake.calls).toEqual([]);
      expect(local).not.toHaveBeenCalled();
    });

    it('goes on from this device when that is what failed, without opening the account again', async () => {
      const { service, fake } = setup({ user: fakeUser() }, { stored: true });
      const local = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('IndexedDB'));
      await expect(service.deleteAccount(UID, local)).rejects.toEqual(
        new AuthFailure('device-left'),
      );
      expect(fake.calls).toEqual(['delete']);
      expect(await service.recheck()).toBe('ready');
      expect(fake.calls).not.toContain('open');
      // However long she takes to try again.
      fake.state.user = { ...fakeUser(), signedInAt: 0 };
      await service.deleteAccount(UID, local);
      expect(fake.calls).toEqual(['delete', 'renew', 'deleteUser', 'signOut']);
      expect(service.state).toBe('signed-out');
    });

    it('deletes nothing if the signed-in user is not the one she confirmed', async () => {
      const { service, fake } = setup({ user: fakeUser('another') }, { stored: true });
      const local = vi.fn();
      await expect(service.deleteAccount(UID, local)).rejects.toEqual(
        new AuthFailure('sign-in-again'),
      );
      expect(fake.calls).not.toContain('delete');
      expect(local).not.toHaveBeenCalled();
    });

    it('leaves another user alone when one signs in halfway', async () => {
      const { service, fake } = setup({ user: fakeUser() }, { stored: true });
      await service.refresh();
      await service.deleteAccount(UID, async () => {
        fake.state.user = fakeUser('another');
        throw new Error('the outbox is another one now');
      });
      expect(fake.state.user?.uid).toBe(fakeUser('another').uid);
      expect(fake.calls).not.toContain('signOut');
      await vi.waitFor(() => expect(service.state).toBe('ready'));
      expect((await service.credentials())?.userId).toBe('another');
    });

    it('says so when the records are gone but the account is not', async () => {
      const { service } = setup({ user: fakeUser(), deleteUserError: NETWORK }, { stored: true });
      await service.deleteAccount(UID, async () => undefined);
      expect(service.state).toBe('signed-out');
      expect(service.takeFailure()).toBe('account-left');
    });
  });
});

function assertFail(): never {
  throw new TypeError('Failed to fetch dynamically imported module');
}
