/** 30 days, the same limit as private.mfa_policy_check() on the server (P2). */
export const SIGN_IN_MAX_AGE_S = 2_592_000;
/** Allowed clock difference with the server for a timestamp in the future. */
export const FUTURE_SKEW_S = 60;

export interface AuthMethodEntry {
  readonly method: string;
  readonly timestamp: number;
}

export type AccessCheck = 'ok' | 'missing' | 'expired';

/**
 * Mirrors the server rule: a session reads data if it was opened with an OAuth provider
 * (Google) in the last 30 days, or if it is aal2 with a TOTP from the last 30 days. The app
 * only offers Google. A password on its own is never enough.
 */
export function checkAccess(
  aal: string | null,
  methods: readonly (AuthMethodEntry | string)[],
  nowS: number,
): AccessCheck {
  const checks = [
    checkAge('oauth', methods, nowS),
    aal === 'aal2' ? checkAge('totp', methods, nowS) : 'missing',
  ];
  return checks.includes('ok') ? 'ok' : checks.includes('expired') ? 'expired' : 'missing';
}

/**
 * The newest valid entry of the method must be a whole number of seconds, between now minus
 * 30 days (inclusive) and now plus 60 s. A missing, malformed or future entry does not count.
 */
function checkAge(
  method: 'oauth' | 'totp',
  methods: readonly (AuthMethodEntry | string)[],
  nowS: number,
): AccessCheck {
  const stamps = methods
    .filter((m): m is AuthMethodEntry => typeof m === 'object' && m !== null && m.method === method)
    .map((m) => m.timestamp)
    .filter((t) => Number.isInteger(t) && t >= 0 && t <= 999_999_999_999);
  if (stamps.length === 0) {
    return 'missing';
  }
  const newest = Math.max(...stamps);
  if (newest > nowS + FUTURE_SKEW_S) {
    return 'missing';
  }
  return newest >= nowS - SIGN_IN_MAX_AGE_S ? 'ok' : 'expired';
}
