import { inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { SESSION_STORE } from '../supabase/session-storage';
import { AccountApi } from './account-api';
import { AuthFailure, AuthFailureKind, toAuthFailure } from './auth-failure';
import { FIREBASE_CONFIG, firebaseSessionKey } from './firebase-config';
import { GoogleSignIn } from './google-sign-in';
import { Identity, IDENTITY, IdentityUser } from './identity';
import { ACCOUNT_KEY, readStoredAccount, readStoredUserId } from './stored-session';

/**
 * loading: the stored session is still being read, or a sign-in is being finished.
 * signed-out: no session.
 * ready: signed in, with a password or with Google. It lasts until she signs out.
 * needs-totp, totp-expired: no longer produced since the codes were dropped (30 Dec 2026). The
 * sync engine still handles them.
 */
export type SessionState = 'loading' | 'signed-out' | 'needs-totp' | 'totp-expired' | 'ready';

/**
 * How long to wait for the session check before deciding from what this device keeps.
 */
export const SESSION_CHECK_TIMEOUT_MS = new InjectionToken<number>('SESSION_CHECK_TIMEOUT_MS', {
  providedIn: 'root',
  factory: () => 8000,
});

/** false when the browser knows it has no network. A token so tests can set it. */
export const IS_ONLINE = new InjectionToken<() => boolean>('IS_ONLINE', {
  providedIn: 'root',
  factory: () => () => globalThis.navigator?.onLine !== false,
});

/** Firebase deletes a user only within five minutes of signing in. One is left as a margin. */
const RECENT_MS = 4 * 60_000;

/**
 * Who is signed in. The account lives in Firebase and the data in Supabase: a session is ready
 * when Firebase has a user and the database has told which account that user owns.
 */
@Injectable({ providedIn: 'root' })
export class SessionService implements OnDestroy {
  private readonly loadIdentity = inject(IDENTITY);
  private readonly api = inject(AccountApi);
  private readonly google = inject(GoogleSignIn);
  private readonly store = inject(SESSION_STORE);
  private readonly sessionKey = firebaseSessionKey(inject(FIREBASE_CONFIG));
  private readonly checkTimeoutMs = inject(SESSION_CHECK_TIMEOUT_MS);
  private readonly isOnline = inject(IS_ONLINE);
  private readonly stateSubject = new BehaviorSubject<SessionState>('loading');
  private failure: AuthFailureKind | null = null;
  /** The sign-in this page was opened to finish. The state is not computed before it ends. */
  private readonly returning: Promise<void>;
  private unsubscribe: (() => void) | null = null;
  private destroyed = false;
  private checking: Promise<SessionState> | null = null;
  /** Whose session was ready last. */
  private account: string | null = null;
  /** The user whose records were deleted while the rest of the deletion is not finished. */
  private deletedUid: string | null = null;

  /** Read-only session state. Emits the current value on subscription. */
  readonly state$: Observable<SessionState> = this.stateSubject.asObservable();

  private readonly onOnline = () => void this.refresh();

  constructor() {
    // A state decided offline is checked with the server as soon as the network is back.
    globalThis.addEventListener?.('online', this.onOnline);
    this.returning = this.finishGoogle();
    void this.refresh();
  }

  get state(): SessionState {
    return this.stateSubject.value;
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    globalThis.removeEventListener?.('online', this.onOnline);
    this.unsubscribe?.();
  }

  /** Recomputes the state. Never throws. */
  async refresh(): Promise<SessionState> {
    let next = await this.computeState();
    const account = next === 'ready' ? readStoredUserId(this.store) : null;
    if (account && this.account && account !== this.account) {
      // Another account signed in from another tab. Close this one first, so every screen drops
      // the values it holds, and open the new one after that.
      next = 'signed-out';
      setTimeout(() => void this.refresh(), 0);
    }
    this.account = next === 'ready' ? account : null;
    if (next !== this.stateSubject.value) {
      this.stateSubject.next(next);
    }
    return next;
  }

  /**
   * The server refused a request: renew the token and ask again whose account it is. If the
   * server does not accept the session, this device signs out. One check at a time.
   */
  recheck(): Promise<SessionState> {
    this.checking ??= (async () => {
      try {
        const token = await (await this.identity()).token(true);
        if (token) {
          await this.openAccount(token);
        }
      } catch (error) {
        if (toAuthFailure(error).kind === 'sign-in-again') {
          this.failure = 'sign-in-again';
          await this.signOutLocal().catch(() => undefined);
        }
      }
      return this.refresh();
    })().finally(() => (this.checking = null));
    return this.checking;
  }

  /** Never keeps or logs the password. */
  signInWithPassword(email: string, password: string): Promise<void> {
    return this.enter((identity) => identity.signIn(email, password));
  }

  register(name: string, email: string, password: string): Promise<void> {
    return this.enter((identity) => identity.register(name, email, password));
  }

  /** Leaves the app to choose a Google account. The app never sees the Google password. */
  async signInWithGoogle(): Promise<void> {
    if (!this.isOnline()) {
      // Leaving the app without a network would end on the browser's error page.
      throw new AuthFailure('network');
    }
    await this.google.leave();
  }

  /** Firebase answers the same whether the address has an account or not. */
  async sendPasswordReset(email: string): Promise<void> {
    try {
      await (await this.identity()).sendPasswordReset(email);
    } catch (error) {
      const failure = toAuthFailure(error);
      if (failure.kind !== 'invalid-credentials') {
        throw failure;
      }
    }
  }

  /**
   * Why the last sign-in did not work, or why the session ended, once. Ask for it when the state
   * is known. Later calls return null, so an old reason is not shown again.
   */
  takeFailure(): AuthFailureKind | null {
    const failure = this.failure;
    this.failure = null;
    return failure;
  }

  async user(): Promise<IdentityUser | null> {
    return (await this.identity()).user();
  }

  /** The token for a request, with the account it belongs to. null without a session. */
  async credentials(): Promise<{ readonly userId: string; readonly token: string } | null> {
    const current = await (await this.identity()).token();
    const stored = readStoredAccount(this.store);
    return current && stored?.uid === current.uid
      ? { userId: stored.account, token: current.token }
      : null;
  }

  /** Whether the account can be deleted now, or she has to sign in again first. */
  async canDeleteAccount(): Promise<boolean> {
    const user = await this.user();
    return !!user && (user.uid === this.deletedUid || Date.now() - user.signedInAt < RECENT_MS);
  }

  /**
   * Deletes every record on the server, then what deleteLocal removes from this device, then the
   * account, and signs out. It cannot be undone. uid is the user she confirmed: if another one
   * signs in meanwhile, from another tab, nothing of the new one is touched.
   *
   * device-left: the records are gone, but not what this device keeps. Call it again to go on
   * from there; until then the account is not opened again.
   */
  async deleteAccount(uid: string, deleteLocal: () => Promise<void>): Promise<void> {
    try {
      if (!(await this.canDeleteAccount())) {
        throw new AuthFailure('sign-in-again');
      }
      const identity = await this.identity();
      const current = await identity.token();
      if (current?.uid !== uid) {
        throw new AuthFailure('sign-in-again');
      }
      if (this.deletedUid !== uid) {
        await this.api.delete(current.token);
        this.deletedUid = uid;
      }
      try {
        await deleteLocal();
      } catch {
        if ((await identity.user())?.uid === uid) {
          throw new AuthFailure('device-left');
        }
      }
      await identity.deleteUser(uid).catch(() => {
        this.failure = 'account-left';
      });
      const left = await identity.user();
      if (left && left.uid !== uid) {
        await this.refresh();
        return;
      }
    } catch (error) {
      throw toAuthFailure(error);
    }
    await this.signOutLocal();
  }

  /**
   * Last step of the sign-out protocol (7.4) for this device: no session data left in storage,
   * checked by reading it back. Other devices stay signed in. Pending changes are handled before
   * this by the sync service.
   */
  async signOutLocal(): Promise<void> {
    await this.identity()
      .then((identity) => identity.signOut())
      .catch(() => undefined);
    const keys = [ACCOUNT_KEY, this.sessionKey];
    for (const key of keys) {
      this.store.removeItem(key);
    }
    if (keys.some((key) => this.store.getItem(key) !== null)) {
      throw new AuthFailure('unexpected');
    }
    this.account = null;
    this.deletedUid = null;
    this.stateSubject.next('signed-out');
  }

  /** Loads the library on first use and listens to its changes. */
  private async identity(): Promise<Identity> {
    let identity: Identity;
    try {
      identity = await this.loadIdentity();
    } catch {
      // The library could not be loaded, usually because there is no network. The next call
      // tries again.
      throw new AuthFailure('network');
    }
    if (!this.unsubscribe && !this.destroyed) {
      this.unsubscribe = identity.onChange(() => setTimeout(() => void this.refresh(), 0));
    }
    return identity;
  }

  private async enter(signIn: (identity: Identity) => Promise<void>): Promise<void> {
    this.failure = null;
    try {
      const identity = await this.identity();
      await signIn(identity);
      const token = await identity.token();
      if (!token) {
        throw new AuthFailure('unexpected');
      }
      await this.openAccount(token);
    } catch (error) {
      throw toAuthFailure(error);
    }
    await this.refresh();
  }

  private async openAccount(current: { uid: string; token: string }): Promise<void> {
    if (current.uid === this.deletedUid) {
      // Opening it would create it again in the middle of its deletion.
      throw new AuthFailure('unexpected');
    }
    const account = await this.api.open(current.token);
    // She may have signed out, or in as someone else, while the server was answering.
    if ((await (await this.identity()).user())?.uid === current.uid) {
      this.store.setItem(ACCOUNT_KEY, JSON.stringify({ uid: current.uid, account }));
    }
  }

  /** Finishes the return from Google. Never throws. */
  private async finishGoogle(): Promise<void> {
    const answer = this.google.take();
    if (!answer) {
      return;
    }
    if ('failure' in answer) {
      this.failure = answer.failure;
      return;
    }
    try {
      await this.withTimeout(
        this.identity().then(async (identity) => {
          await identity.signInWithGoogle(answer.idToken, answer.nonce);
          // The database must see this sign-in even if the device already knew the account: the
          // first one with Google ends the sessions opened before it (private.account.not_before).
          this.store.removeItem(ACCOUNT_KEY);
        }),
      );
    } catch (error) {
      this.failure = toAuthFailure(error).kind;
    }
  }

  private async computeState(): Promise<SessionState> {
    await this.returning;
    if (!this.isOnline()) {
      return this.offlineState();
    }
    try {
      // The timeout covers loading the library too: a network that never answers must not leave
      // the app loading.
      return await this.withTimeout(this.check());
    } catch (error) {
      const { kind } = toAuthFailure(error);
      if (kind === 'network') {
        if (this.offlineState() === 'signed-out') {
          this.failure ??= kind;
        }
        return this.offlineState();
      }
      // The session ended: without a network it must not look open again.
      this.store.removeItem(ACCOUNT_KEY);
      this.failure ??= kind;
      return 'signed-out';
    }
  }

  private async check(): Promise<SessionState> {
    const identity = await this.identity();
    // Renews an expired token, so a session ended by Firebase is noticed here.
    const token = await identity.token();
    if (!token) {
      this.store.removeItem(ACCOUNT_KEY);
      return 'signed-out';
    }
    if (readStoredAccount(this.store)?.uid !== token.uid) {
      await this.openAccount(token);
    }
    return this.offlineState();
  }

  /**
   * What this device knows by itself. "No session" and "no network" are not the same: the server
   * checks every request again once it can be reached.
   */
  private offlineState(): SessionState {
    return readStoredUserId(this.store) ? 'ready' : 'signed-out';
  }

  private async withTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AuthFailure('network')), this.checkTimeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
