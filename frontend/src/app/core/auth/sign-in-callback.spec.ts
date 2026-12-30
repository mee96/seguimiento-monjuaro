import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { parseCallback, SIGN_IN_CALLBACK } from './sign-in-callback';

const parse = (address: string) => parseCallback(new URL(address, 'https://app.invalid'));

describe('parseCallback', () => {
  it('reads the one-time code only at the sign-in address', () => {
    expect(parse('/acceso?code=abc')).toEqual({ code: 'abc' });
    expect(parse('/diario?code=abc')).toBeNull();
    expect(parse('/acceso')).toBeNull();
    expect(parse('/acceso?code=')).toBeNull();
  });

  it.each([
    ['?error=access_denied&error_code=signup_disabled&error_description=x', 'not-allowed'],
    ['#error=access_denied&error_code=signup_disabled', 'not-allowed'],
    ['?error=access_denied&error_code=user_banned', 'not-allowed'],
    ['?error=access_denied&error_description=x', 'cancelled'],
    ['?error=server_error&error_code=unexpected_failure', 'unexpected'],
    ['?error=server_error', 'unexpected'],
    ['?code=abc&error=server_error', 'unexpected'],
  ])('turns %s into %s', (query, failure) => {
    expect(parse('/acceso' + query)).toEqual({ failure });
  });

  it('never takes a token from the address', () => {
    expect(parse('/acceso#access_token=a&refresh_token=b&code=c')).toBeNull();
  });
});

describe('SIGN_IN_CALLBACK', () => {
  function open(address: string) {
    const replaceState = vi.fn();
    const href = 'https://app.invalid' + address;
    const defaultView = { location: { href }, history: { state: null, replaceState } };
    TestBed.configureTestingModule({
      providers: [{ provide: DOCUMENT, useValue: { defaultView, querySelectorAll: () => [] } }],
    });
    return { value: TestBed.inject(SIGN_IN_CALLBACK), replaceState };
  }

  it('removes the code from the address', () => {
    const { value, replaceState } = open('/acceso?code=abc');
    expect(value).toEqual({ code: 'abc' });
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/acceso');
  });

  it('leaves any other address as it is', () => {
    const { value, replaceState } = open('/diario?day=2027-01-01');
    expect(value).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });
});
