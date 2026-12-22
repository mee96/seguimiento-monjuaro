import { isAuthError, isAuthRetryableFetchError } from '@supabase/supabase-js';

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
  if (isAuthRetryableFetchError(error)) {
    return new AuthFailure('network');
  }
  if (isAuthError(error)) {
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
