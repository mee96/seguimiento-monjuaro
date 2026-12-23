import { inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BehaviorSubject, Observable } from 'rxjs';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { SESSION_STORE } from '../supabase/session-storage';
import { SUPABASE_CLIENT } from '../supabase/supabase-client';
import { AuthFailure, isRetryableAuthError, toAuthFailure } from './auth-failure';
import { readStoredClaims } from './stored-session';
import { AuthMethodEntry, checkTotpAge } from './totp-age';

/**
 * loading: the stored session is still being read.
 * signed-out: no session.
 * needs-totp: password accepted (aal1), TOTP not verified yet.
 * totp-expired: aal2, but the last TOTP is older than 30 days, so the server returns no data (P2).
 * ready: aal2 with a TOTP from the last 30 days.
 */
export type SessionState = 'loading' | 'signed-out' | 'needs-totp' | 'totp-expired' | 'ready';

export interface TotpEnrolment {
  readonly factorId: string;
  /** SVG data URL for the authenticator app. Show it once; never store or log it. */
  readonly qrCode: string;
  /** Shown once for manual entry; never store or log it. */
  readonly secret: string;
}

export interface TotpFactor {
  readonly id: string;
  readonly friendlyName: string | null;
}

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
  private unsubscribe: (() => void) | null = null;
  private destroyed = false;

  /** Read-only session state. Emits the current value on subscription. */
  readonly state$: Observable<SessionState> = this.stateSubject.asObservable();

  private readonly onOnline = () => void this.refresh();

  constructor() {
    // A state decided offline is checked with the server as soon as the network is back.
    globalThis.addEventListener?.('online', this.onOnline);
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

  /** Password step. The session stays aal1 until a TOTP is verified. */
  async signIn(email: string, password: string): Promise<SessionState> {
    const { error } = await (await this.auth()).signInWithPassword({ email, password });
    if (error) {
      throw toAuthFailure(error);
    }
    return this.refresh();
  }

  /** Verified TOTP factors of the signed-in user (check 3 expects two). */
  async listTotpFactors(): Promise<TotpFactor[]> {
    const { data, error } = await (await this.auth()).mfa.listFactors();
    if (error) {
      throw toAuthFailure(error);
    }
    return data.totp.map((f) => ({ id: f.id, friendlyName: f.friendly_name ?? null }));
  }

  /** Starts a TOTP enrolment. It only counts once verifyTotp succeeds with a code from the app. */
  async enrolTotp(friendlyName: string): Promise<TotpEnrolment> {
    await this.removeUnverifiedTotp(friendlyName);
    const { data, error } = await (
      await this.auth()
    ).mfa.enroll({ factorType: 'totp', friendlyName });
    if (error) {
      throw toAuthFailure(error);
    }
    return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
  }

  /** Verifies a 6-digit code. On success the session becomes aal2 with a new TOTP timestamp. */
  async verifyTotp(factorId: string, code: string): Promise<SessionState> {
    if (!/^[0-9]{6}$/.test(code)) {
      throw new AuthFailure('invalid-code');
    }
    const { error } = await (await this.auth()).mfa.challengeAndVerify({ factorId, code });
    if (error) {
      throw toAuthFailure(error);
    }
    return this.refresh();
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

  /**
   * An enrolment interrupted by a reload leaves an unverified factor with the same name, and the
   * next enrol would fail. Remove only unverified TOTP factors with that name, never a verified one.
   */
  private async removeUnverifiedTotp(friendlyName: string): Promise<void> {
    const { data, error } = await (await this.auth()).mfa.listFactors();
    if (error) {
      throw toAuthFailure(error);
    }
    const stale = data.all.filter(
      (f) =>
        f.factor_type === 'totp' && f.status === 'unverified' && f.friendly_name === friendlyName,
    );
    for (const factor of stale) {
      const { error: unenrolError } = await (
        await this.auth()
      ).mfa.unenroll({ factorId: factor.id });
      if (unenrolError) {
        throw toAuthFailure(unenrolError);
      }
    }
  }

  private async computeState(): Promise<SessionState> {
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
      if (data.currentLevel !== 'aal2') {
        return 'needs-totp';
      }
      return this.fromTotp(data.currentAuthenticationMethods);
    } catch (error) {
      const offline =
        (error instanceof AuthFailure && error.kind === 'network') || isRetryableAuthError(error);
      return offline ? this.offlineState() : 'signed-out';
    }
  }

  /**
   * The server cannot be reached, so an expired access token cannot be refreshed. Supabase then
   * reports no session but keeps it stored. "No session" and "no network" are not the same: decide
   * from the tokens this device still holds, with the same 30-day TOTP rule (P2). The server checks
   * every request again once it is reachable; a session ended elsewhere (scope global) is only
   * noticed then.
   */
  private offlineState(): SessionState {
    const claims = readStoredClaims(this.store);
    if (!claims) {
      return 'signed-out';
    }
    if (claims.aal !== 'aal2') {
      return 'needs-totp';
    }
    return this.fromTotp(claims.amr);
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

  private fromTotp(methods: readonly (AuthMethodEntry | string)[]): SessionState {
    const totp = checkTotpAge(methods, this.now());
    return totp === 'ok' ? 'ready' : totp === 'expired' ? 'totp-expired' : 'needs-totp';
  }
}
