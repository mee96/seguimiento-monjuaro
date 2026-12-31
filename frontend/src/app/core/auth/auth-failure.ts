export type AuthFailureKind =
  | 'invalid-credentials'
  | 'email-in-use'
  | 'invalid-email'
  | 'weak-password'
  | 'not-allowed'
  | 'cancelled'
  | 'sign-in-again'
  | 'rate-limited'
  /** The records were deleted, but the account in Firebase was not. */
  | 'account-left'
  /** The records were deleted on the server, but not what this device keeps. */
  | 'device-left'
  | 'network'
  | 'unexpected';

/** The codes of Firebase Authentication the app tells apart. */
const CODES = new Map<unknown, AuthFailureKind>(
  Object.entries({
    'auth/invalid-credential': 'invalid-credentials',
    'auth/wrong-password': 'invalid-credentials',
    'auth/user-not-found': 'invalid-credentials',
    'auth/email-already-in-use': 'email-in-use',
    'auth/invalid-email': 'invalid-email',
    'auth/missing-email': 'invalid-email',
    'auth/weak-password': 'weak-password',
    'auth/password-does-not-meet-requirements': 'weak-password',
    'auth/user-disabled': 'not-allowed',
    'auth/requires-recent-login': 'sign-in-again',
    'auth/user-token-expired': 'sign-in-again',
    'auth/too-many-requests': 'rate-limited',
    'auth/network-request-failed': 'network',
    'auth/timeout': 'network',
  }),
);

/**
 * The only error the session service throws. It carries a kind, never the message of the
 * provider, a token or a password.
 */
export class AuthFailure extends Error {
  constructor(readonly kind: AuthFailureKind) {
    super(`Sign-in failure: ${kind}`);
    this.name = 'AuthFailure';
  }
}

/** Reads the code structurally, so this file does not pull the library into the first load. */
export function toAuthFailure(error: unknown): AuthFailure {
  if (error instanceof AuthFailure) {
    return error;
  }
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  return new AuthFailure(CODES.get(code) ?? 'unexpected');
}
