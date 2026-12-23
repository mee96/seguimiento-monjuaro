/**
 * The shape of an error from the Supabase Auth client. Checked structurally, as the library's
 * own isAuthError does, so this file does not pull the library into the initial bundle.
 */
interface AuthErrorLike {
  readonly __isAuthError: true;
  readonly name: string;
  readonly status?: number;
  readonly code?: string;
}

export function isAuthErrorLike(error: unknown): error is AuthErrorLike {
  return typeof error === 'object' && error !== null && '__isAuthError' in error;
}

/** A request that never reached the server, or a 5xx/timeout the client may retry. */
export function isRetryableAuthError(error: unknown): boolean {
  return isAuthErrorLike(error) && error.name === 'AuthRetryableFetchError';
}

export type AuthFailureKind =
  'invalid-credentials' | 'invalid-code' | 'rate-limited' | 'network' | 'unexpected';

const MESSAGES: Record<AuthFailureKind, string> = {
  'invalid-credentials': 'The email or the password is not correct.',
  'invalid-code': 'The code is not valid or has expired.',
  'rate-limited': 'Too many attempts. Wait a few minutes and try again.',
  network: 'There is no connection with the server.',
  unexpected: 'Something went wrong. Try again.',
};

/**
 * The only error the session service throws. It carries a kind and a fixed message, never the
 * server message, a token, a code or a password.
 */
export class AuthFailure extends Error {
  constructor(readonly kind: AuthFailureKind) {
    super(MESSAGES[kind]);
    this.name = 'AuthFailure';
  }
}

export function toAuthFailure(error: unknown): AuthFailure {
  if (error instanceof AuthFailure) {
    return error;
  }
  if (isRetryableAuthError(error)) {
    return new AuthFailure('network');
  }
  if (isAuthErrorLike(error)) {
    if (error.status === 429 || error.code === 'over_request_rate_limit') {
      return new AuthFailure('rate-limited');
    }
    if (error.code === 'invalid_credentials') {
      return new AuthFailure('invalid-credentials');
    }
    if (error.code === 'mfa_verification_failed' || error.code === 'mfa_challenge_expired') {
      return new AuthFailure('invalid-code');
    }
  }
  return new AuthFailure('unexpected');
}
