import { inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import { SupabaseClient } from '@supabase/supabase-js';
import { BehaviorSubject, Observable } from 'rxjs';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { SESSION_STORE } from '../supabase/session-storage';
import { SUPABASE_CLIENT } from '../supabase/supabase-client';
import { AuthFailure, toAuthFailure } from './auth-failure';
import { checkTotpAge } from './totp-age';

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

/** Session keys the client may write. They are removed and read back on sign-out. */
const STORED_KEYS = [
  SESSION_STORAGE_KEY,
  `${SESSION_STORAGE_KEY}-code-verifier`,
  `${SESSION_STORAGE_KEY}-user`,
];

@Injectable({ providedIn: 'root' })
export class SessionService implements OnDestroy {
  private readonly auth: SupabaseClient['auth'] = inject(SUPABASE_CLIENT).auth;
  private readonly store = inject(SESSION_STORE);
  private readonly now = inject(NOW_SECONDS);
  private readonly stateSubject = new BehaviorSubject<SessionState>('loading');
  private readonly unsubscribe: () => void;

  /** Read-only session state. Emits the current value on subscription. */
  readonly state$: Observable<SessionState> = this.stateSubject.asObservable();

  constructor() {
    const { data } = this.auth.onAuthStateChange(() => {
      // Supabase advises against calling the client inside this callback.
      setTimeout(() => void this.refresh(), 0);
    });
    this.unsubscribe = () => data.subscription.unsubscribe();
    void this.refresh();
  }

  get state(): SessionState {
    return this.stateSubject.value;
  }

  ngOnDestroy(): void {
    this.unsubscribe();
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
    const { error } = await this.auth.signInWithPassword({ email, password });
    if (error) {
      throw toAuthFailure(error);
    }
    return this.refresh();
  }

  /** Verified TOTP factors of the signed-in user (check 3 expects two). */
  async listTotpFactors(): Promise<TotpFactor[]> {
    const { data, error } = await this.auth.mfa.listFactors();
    if (error) {
      throw toAuthFailure(error);
    }
    return data.totp.map((f) => ({ id: f.id, friendlyName: f.friendly_name ?? null }));
  }

  /** Starts a TOTP enrolment. It only counts once verifyTotp succeeds with a code from the app. */
  async enrolTotp(friendlyName: string): Promise<TotpEnrolment> {
    await this.removeUnverifiedTotp(friendlyName);
    const { data, error } = await this.auth.mfa.enroll({ factorType: 'totp', friendlyName });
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
    const { error } = await this.auth.mfa.challengeAndVerify({ factorId, code });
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
      const { error } = await this.auth.signOut({ scope: 'local' });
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
    const { data, error } = await this.auth.mfa.listFactors();
    if (error) {
      throw toAuthFailure(error);
    }
    const stale = data.all.filter(
      (f) =>
        f.factor_type === 'totp' && f.status === 'unverified' && f.friendly_name === friendlyName,
    );
    for (const factor of stale) {
      const { error: unenrolError } = await this.auth.mfa.unenroll({ factorId: factor.id });
      if (unenrolError) {
        throw toAuthFailure(unenrolError);
      }
    }
  }

  private async computeState(): Promise<SessionState> {
    try {
      const { data: sessionData } = await this.auth.getSession();
      if (!sessionData.session) {
        return 'signed-out';
      }
      const { data, error } = await this.auth.mfa.getAuthenticatorAssuranceLevel();
      if (error || data.currentLevel !== 'aal2') {
        return 'needs-totp';
      }
      const totp = checkTotpAge(data.currentAuthenticationMethods, this.now());
      return totp === 'ok' ? 'ready' : totp === 'expired' ? 'totp-expired' : 'needs-totp';
    } catch {
      return 'signed-out';
    }
  }
}
