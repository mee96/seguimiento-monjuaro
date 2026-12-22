import { checkTotpAge, TOTP_FUTURE_SKEW_S, TOTP_MAX_AGE_S } from './totp-age';

const NOW = 1_800_000_000;

describe('checkTotpAge (same rule as private.mfa_policy_check)', () => {
  it('accepts a recent TOTP', () => {
    expect(checkTotpAge([{ method: 'totp', timestamp: NOW - 60 }], NOW)).toBe('ok');
  });

  it('accepts a TOTP exactly 30 days old and rejects one a second older', () => {
    expect(checkTotpAge([{ method: 'totp', timestamp: NOW - TOTP_MAX_AGE_S }], NOW)).toBe('ok');
    expect(checkTotpAge([{ method: 'totp', timestamp: NOW - TOTP_MAX_AGE_S - 1 }], NOW)).toBe(
      'expired',
    );
  });

  it('accepts 60 s of clock skew and treats anything later as missing', () => {
    expect(checkTotpAge([{ method: 'totp', timestamp: NOW + TOTP_FUTURE_SKEW_S }], NOW)).toBe('ok');
    expect(checkTotpAge([{ method: 'totp', timestamp: NOW + TOTP_FUTURE_SKEW_S + 1 }], NOW)).toBe(
      'missing',
    );
  });

  it('uses the newest TOTP entry', () => {
    const methods = [
      { method: 'totp', timestamp: NOW - TOTP_MAX_AGE_S - 100 },
      { method: 'totp', timestamp: NOW - 10 },
    ];
    expect(checkTotpAge(methods, NOW)).toBe('ok');
  });

  it('needs a TOTP when there is none, it is malformed or only other methods exist', () => {
    expect(checkTotpAge([], NOW)).toBe('missing');
    expect(checkTotpAge([{ method: 'password', timestamp: NOW }], NOW)).toBe('missing');
    expect(checkTotpAge(['totp', 'password'], NOW)).toBe('missing');
    expect(checkTotpAge([{ method: 'totp', timestamp: NOW - 0.5 }], NOW)).toBe('missing');
    expect(checkTotpAge([{ method: 'totp', timestamp: -1 }], NOW)).toBe('missing');
    expect(checkTotpAge([{ method: 'totp', timestamp: Number.NaN }], NOW)).toBe('missing');
    expect(checkTotpAge([{ method: 'totp', timestamp: 1e12 }], NOW)).toBe('missing');
  });
});
