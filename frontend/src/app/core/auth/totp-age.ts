/** 30 days, the same limit as private.mfa_policy_check() on the server (P2). */
export const TOTP_MAX_AGE_S = 2_592_000;
/** Allowed clock difference with the server for a TOTP timestamp in the future. */
export const TOTP_FUTURE_SKEW_S = 60;

export interface AuthMethodEntry {
  readonly method: string;
  readonly timestamp: number;
}

export type TotpCheck = 'ok' | 'missing' | 'expired';

/**
 * Mirrors the server rule: the newest valid TOTP entry must be a whole number of seconds,
 * between now minus 30 days (inclusive) and now plus 60 s. A missing, malformed or future
 * entry means a TOTP is needed; an entry older than 30 days means a new TOTP is needed.
 */
export function checkTotpAge(
  methods: readonly (AuthMethodEntry | string)[],
  nowS: number,
): TotpCheck {
  const stamps = methods
    .filter((m): m is AuthMethodEntry => typeof m === 'object' && m !== null && m.method === 'totp')
    .map((m) => m.timestamp)
    .filter((t) => Number.isInteger(t) && t >= 0 && t <= 999_999_999_999);
  if (stamps.length === 0) {
    return 'missing';
  }
  const newest = Math.max(...stamps);
  if (newest > nowS + TOTP_FUTURE_SKEW_S) {
    return 'missing';
  }
  return newest >= nowS - TOTP_MAX_AGE_S ? 'ok' : 'expired';
}
