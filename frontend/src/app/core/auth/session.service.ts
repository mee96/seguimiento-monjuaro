import { DOCUMENT } from '@angular/common';
import { inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BehaviorSubject, Observable } from 'rxjs';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { SESSION_STORE } from '../supabase/session-storage';
import { SUPABASE_CLIENT } from '../supabase/supabase-client';
import { AuthFailure, AuthFailureKind, isRetryableAuthError, toAuthFailure } from './auth-failure';
import { readStoredClaims } from './stored-session';
import { AuthMethodEntry, checkAccess } from './session-access';
import { CALLBACK_PATH, SIGN_IN_CALLBACK, SignInCallback } from './sign-in-callback';

/**
 * loading: the stored session is still being read, or a sign-in is being finished.
 * signed-out: no session.
 * needs-totp: a session the server does not accept, such as one opened with a password alone.
 * totp-expired: she signed in more than 30 days ago, so the server returns no data (P2).
 * ready: signed in with Google in the last 30 days (or aal2 with a TOTP from the last 30 days).
 *
 * In both middle states the way out is to sign in with Google again. They keep their names
 * because the sync engine uses them too.
 */
export type SessionState = 'loading' | 'signed-out' | 'needs-totp' | 'totp-expired' | 'ready';

export interface SignOutResult {
  /**
   * false when the server could not be reached. The device no longer holds the tokens, so it
   * cannot end that server session later: it stays open until a sign-out of every session
   * (scope global) from another signed-in device. The app must say so.
   */
  readonly serverSignedOut: boolean;
}

/** Current time in seconds. A token so tests can move the clock. */
export const NOW_SECONDS = new InjectionToken<() => number>('NOW_SECONDS', {
  providedIn: 'root',
  factory: () => () => Math.floor(Date.now() / 1000),
});

/**
 * How long to wait for the session check before deciding from the stored session. Without a
 * network the client keeps retrying the token refresh for about 25 s.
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

const TIMED_OUT = Symbol('timed out');

/** Session keys the client may write. They are removed and read back on sign-out. */
const STORED_KEYS = [
  SESSION_STORAGE_KEY,
  `${SESSION_STORAGE_KEY}-code-verifier`,
  `${SESSION_STORAGE_KEY}-flows-code-verifier`,
  `${SESSION_STORAGE_KEY}-user`,
];

@Injectable({ providedIn: 'root' })
export class SessionService implements OnDestroy {
  private readonly loadClient = inject(SUPABASE_CLIENT);
  private readonly store = inject(SESSION_STORE);
  private readonly now = inject(NOW_SECONDS);
  private readonly checkTimeoutMs = inject(SESSION_CHECK_TIMEOUT_MS);
  private readonly isOnline = inject(IS_ONLINE);
  private readonly stateSubject = new BehaviorSubject<SessionState>('loading');
  private readonly document = inject(DOCUMENT);
  private callbackFailure: AuthFailureKind | null = null;
  /** The sign-in this page was opened to finish. The state is not computed before it ends. */
  private readonly callback: Promise<void>;
  private unsubscribe: (() => void) | null = null;
  private destroyed = false;

  /** Read-only session state. Emits the current value on subscription. */
  readonly state$: Observable<SessionState> = this.stateSubject.asObservable();

  private readonly onOnline = () => void this.refresh();

  constructor() {
    // A state decided offline is checked with the server as soon as the network is back.
    globalThis.addEventListener?.('online', this.onOnline);
    this.callback = this.finishSignIn(inject(SIGN_IN_CALLBACK));
    void this.refresh();
  }

  /** The client's auth API. Loads the library on first use and listens to its auth events. */
  private async auth(): Promise<SupabaseClient['auth']> {
    let client: SupabaseClient;
    try {
      client = await this.loadClient();
    } catch {
      // The library chunk could not be loaded, usually because there is no network. The next
      // call tries again.
      throw new AuthFailure('network');
    }
    if (!this.unsubscribe && !this.destroyed) {
      const { data } = client.auth.onAuthStateChange(() => {
        // Supabase advises against calling the client inside this callback.
        setTimeout(() => void this.refresh(), 0);
      });
      this.unsubscribe = () => data.subscription.unsubscribe();
    }
    return client.auth;
  }

  get state(): SessionState {
    return this.stateSubject.value;
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    globalThis.removeEventListener?.('online', this.onOnline);
    this.unsubscribe?.();
  }

  /** Recomputes the state from the current tokens. Never throws. */
  async refresh(): Promise<SessionState> {
    const next = await this.computeState();
    if (next !== this.stateSubject.value) {
      this.stateSubject.next(next);
    }
    return next;
  }

  /**
   * Leaves the app to choose a Google account. Google and Supabase then open the app again at
   * CALLBACK_PATH with a one-time code. The app never sees the Google password.
   */
  async signInWithGoogle(): Promise<void> {
    if (!this.isOnline()) {
      // Leaving the app without a network would end on the browser's error page.
      throw new AuthFailure('network');
    }
    const { error } = await (
      await this.auth()
    ).signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: this.document.location.origin + CALLBACK_PATH,
        // Always show the account chooser: otherwise Google may reuse an account without access.
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) {
      throw toAuthFailure(error);
    }
  }

  /**
   * Why the sign-in this page was opened to finish did not work, once. Ask for it when the state
   * is known. Later calls return null, so an old reason is not shown again.
   */
  takeSignInFailure(): AuthFailureKind | null {
    const failure = this.callbackFailure;
    this.callbackFailure = null;
    return failure;
  }

  /**
   * Last step of the sign-out protocol (7.4) for this device: server sign-out while the tokens are
   * still valid, then no session data left in storage, checked by reading it back.
   * Pending changes are handled before this by the sync service.
   */
  async signOutLocal(): Promise<SignOutResult> {
    let serverSignedOut: boolean;
    try {
      const { error } = await (await this.auth()).signOut({ scope: 'local' });
      serverSignedOut = !error;
    } catch {
      serverSignedOut = false;
    }
    for (const key of STORED_KEYS) {
      this.store.removeItem(key);
    }
    if (STORED_KEYS.some((key) => this.store.getItem(key) !== null)) {
      throw new AuthFailure('unexpected');
    }
    this.stateSubject.next('signed-out');
    return { serverSignedOut };
  }

  /** Exchanges the one-time code for a session. Never throws. */
  private async finishSignIn(callback: SignInCallback | null): Promise<void> {
    if (!callback) {
      return;
    }
    if ('failure' in callback) {
      this.callbackFailure = callback.failure;
      return;
    }
    try {
      const result = await this.withTimeout(
        this.auth().then((auth) => auth.exchangeCodeForSession(callback.code)),
      );
      if (result === TIMED_OUT) {
        this.callbackFailure = 'network';
      } else if (result.error) {
        this.callbackFailure = toAuthFailure(result.error).kind;
      }
    } catch (error) {
      this.callbackFailure = toAuthFailure(error).kind;
    }
  }

  private async computeState(): Promise<SessionState> {
    await this.callback;
    try {
      if (!this.isOnline()) {
        return this.offlineState();
      }
      // The timeout covers loading the library too: a network that never answers must not
      // leave the app loading.
      const read = await this.withTimeout(
        this.auth().then(async (auth) => ({ auth, session: await auth.getSession() })),
      );
      if (read === TIMED_OUT) {
        return this.offlineState();
      }
      const { auth } = read;
      const { data: sessionData, error: sessionError } = read.session;
      if (!sessionData.session) {
        return isRetryableAuthError(sessionError) ? this.offlineState() : 'signed-out';
      }
      const { data, error } = await auth.mfa.getAuthenticatorAssuranceLevel();
      if (error) {
        return isRetryableAuthError(error) ? this.offlineState() : 'needs-totp';
      }
      return this.fromClaims(data.currentLevel, data.currentAuthenticationMethods);
    } catch (error) {
      const offline =
        (error instanceof AuthFailure && error.kind === 'network') || isRetryableAuthError(error);
      return offline ? this.offlineState() : 'signed-out';
    }
  }

  /**
   * The server cannot be reached, so an expired access token cannot be refreshed. Supabase then
   * reports no session but keeps it stored. "No session" and "no network" are not the same: decide
   * from the tokens this device still holds, with the same 30-day rule (P2). The server checks
   * every request again once it is reachable; a session ended elsewhere (scope global) is only
   * noticed then.
   */
  private offlineState(): SessionState {
    const claims = readStoredClaims(this.store);
    if (!claims) {
      return 'signed-out';
    }
    return this.fromClaims(claims.aal, claims.amr);
  }

  private async withTimeout<T>(work: Promise<T>): Promise<T | typeof TIMED_OUT> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), this.checkTimeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private fromClaims(
    aal: string | null,
    methods: readonly (AuthMethodEntry | string)[],
  ): SessionState {
    const access = checkAccess(aal, methods, this.now());
    return access === 'ok' ? 'ready' : access === 'expired' ? 'totp-expired' : 'needs-totp';
  }
}
