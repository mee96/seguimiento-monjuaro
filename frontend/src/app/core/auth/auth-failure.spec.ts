import { FirebaseError } from 'firebase/app';
import { AuthFailure, toAuthFailure } from './auth-failure';

describe('toAuthFailure', () => {
  it('maps the codes of Firebase to a kind', () => {
    for (const [code, kind] of [
      ['auth/invalid-credential', 'invalid-credentials'],
      ['auth/email-already-in-use', 'email-in-use'],
      ['auth/weak-password', 'weak-password'],
      ['auth/too-many-requests', 'rate-limited'],
      ['auth/network-request-failed', 'network'],
      ['auth/user-token-expired', 'sign-in-again'],
      ['auth/internal-error', 'unexpected'],
      ['toString', 'unexpected'],
    ]) {
      expect(toAuthFailure(new FirebaseError(code, 'x')).kind).toBe(kind);
    }
    expect(toAuthFailure(new Error('anything')).kind).toBe('unexpected');
    expect(toAuthFailure(null).kind).toBe('unexpected');
  });

  it('never carries the message of the provider, which may echo what was sent', () => {
    const failure = toAuthFailure(
      new FirebaseError('auth/invalid-credential', 'Synthetic-123 for user@example.test'),
    );
    expect(failure).toBeInstanceOf(AuthFailure);
    expect(failure.message).not.toContain('Synthetic-123');
    expect(failure.message).not.toContain('example.test');
  });
});
