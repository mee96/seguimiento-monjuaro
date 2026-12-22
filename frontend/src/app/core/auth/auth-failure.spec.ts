import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthWeakPasswordError,
  isAuthError,
  isAuthRetryableFetchError,
} from '@supabase/supabase-js';
import { AuthFailure, isAuthErrorLike, isRetryableAuthError, toAuthFailure } from './auth-failure';

describe('structural checks of Supabase errors', () => {
  // They replace the library's own checks so that it can load lazily; they must agree with them.
  const samples: unknown[] = [
    new AuthApiError('server text', 400, 'invalid_credentials'),
    new AuthRetryableFetchError('fetch failed', 0),
    new AuthRetryableFetchError('gateway', 503),
    new AuthSessionMissingError(),
    new AuthWeakPasswordError('weak', 422, ['length']),
    new Error('anything'),
    new TypeError('Failed to fetch'),
    { name: 'AuthRetryableFetchError' },
    null,
    'text',
  ];

  it('agree with isAuthError and isAuthRetryableFetchError of the pinned library', () => {
    for (const sample of samples) {
      expect(isAuthErrorLike(sample)).toBe(isAuthError(sample));
      expect(isRetryableAuthError(sample)).toBe(isAuthRetryableFetchError(sample));
    }
  });
});

describe('toAuthFailure', () => {
  it('maps server errors to a kind with a fixed message', () => {
    expect(toAuthFailure(new AuthApiError('server text', 400, 'invalid_credentials')).kind).toBe(
      'invalid-credentials',
    );
    expect(
      toAuthFailure(new AuthApiError('server text', 422, 'mfa_verification_failed')).kind,
    ).toBe('invalid-code');
    expect(toAuthFailure(new AuthApiError('server text', 422, 'mfa_challenge_expired')).kind).toBe(
      'invalid-code',
    );
    expect(toAuthFailure(new AuthApiError('server text', 429, undefined)).kind).toBe(
      'rate-limited',
    );
    expect(toAuthFailure(new AuthRetryableFetchError('fetch failed', 0)).kind).toBe('network');
    expect(toAuthFailure(new Error('anything')).kind).toBe('unexpected');
  });

  it('never carries the server message, which may echo what was sent', () => {
    const failure = toAuthFailure(
      new AuthApiError('password Synthetic-123 for user@example.test', 400, 'invalid_credentials'),
    );
    expect(failure.message).not.toContain('Synthetic-123');
    expect(failure.message).not.toContain('example.test');
    expect(failure).toBeInstanceOf(AuthFailure);
  });
});
