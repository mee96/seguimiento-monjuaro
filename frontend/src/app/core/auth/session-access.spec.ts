import { checkAccess, FUTURE_SKEW_S, SIGN_IN_MAX_AGE_S } from './session-access';

const NOW = 1_800_000_000;

describe('checkAccess (same rule as private.mfa_policy_check)', () => {
  describe.each([
    ['oauth', 'aal1'],
    ['totp', 'aal2'],
  ])('%s with %s', (method, aal) => {
    const check = (...stamps: number[]) =>
      checkAccess(
        aal,
        stamps.map((timestamp) => ({ method, timestamp })),
        NOW,
      );

    it('accepts a recent entry', () => {
      expect(check(NOW - 60)).toBe('ok');
    });

    it('accepts one exactly 30 days old and rejects one a second older', () => {
      expect(check(NOW - SIGN_IN_MAX_AGE_S)).toBe('ok');
      expect(check(NOW - SIGN_IN_MAX_AGE_S - 1)).toBe('expired');
    });

    it('accepts 60 s of clock skew and treats anything later as missing', () => {
      expect(check(NOW + FUTURE_SKEW_S)).toBe('ok');
      expect(check(NOW + FUTURE_SKEW_S + 1)).toBe('missing');
    });

    it('uses the newest entry', () => {
      expect(check(NOW - SIGN_IN_MAX_AGE_S - 100, NOW - 10)).toBe('ok');
    });

    it('does not count a malformed entry', () => {
      for (const stamp of [NOW - 0.5, -1, Number.NaN, 1e12]) {
        expect(check(stamp)).toBe('missing');
      }
      expect(checkAccess(aal, [method], NOW)).toBe('missing');
    });
  });

  it('never accepts a password, an unknown method or a TOTP without aal2', () => {
    const entry = (method: string) => [{ method, timestamp: NOW }];
    expect(checkAccess('aal1', [], NOW)).toBe('missing');
    expect(checkAccess('aal1', entry('password'), NOW)).toBe('missing');
    expect(checkAccess('aal2', entry('password'), NOW)).toBe('missing');
    expect(checkAccess('aal1', entry('token_refresh'), NOW)).toBe('missing');
    expect(checkAccess('aal1', entry('totp'), NOW)).toBe('missing');
    expect(checkAccess(null, entry('totp'), NOW)).toBe('missing');
  });

  it('is expired, not missing, when a password follows an old Google sign-in', () => {
    const methods = [
      { method: 'password', timestamp: NOW },
      { method: 'oauth', timestamp: NOW - SIGN_IN_MAX_AGE_S - 1 },
    ];
    expect(checkAccess('aal1', methods, NOW)).toBe('expired');
  });
});
