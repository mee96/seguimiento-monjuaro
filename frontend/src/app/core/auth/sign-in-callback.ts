import { DOCUMENT } from '@angular/common';
import { inject, InjectionToken } from '@angular/core';
import { AuthFailureKind } from './auth-failure';

/** Where Google and Supabase send the browser back. It must be in the project's redirect list. */
export const CALLBACK_PATH = '/acceso';

/** What came back in the address: a one-time code to exchange, or the reason there is none. */
export type SignInCallback = { readonly code: string } | { readonly failure: AuthFailureKind };

/**
 * Reads the answer of the sign-in from an address. The code is not a token: it works once, for a
 * few minutes and only with the verifier this device kept (PKCE).
 */
export function parseCallback(url: URL): SignInCallback | null {
  if (url.pathname !== CALLBACK_PATH) {
    return null;
  }
  // Supabase reports an error in the query, in the fragment or in both.
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
  const read = (name: string) => url.searchParams.get(name) ?? fragment.get(name);
  const error = read('error');
  const errorCode = read('error_code');
  if (error || errorCode) {
    if (errorCode === 'signup_disabled' || errorCode === 'user_banned') {
      return { failure: 'not-allowed' };
    }
    return { failure: error === 'access_denied' && !errorCode ? 'cancelled' : 'unexpected' };
  }
  const code = url.searchParams.get('code');
  return code ? { code } : null;
}

/**
 * The answer in the address the app was opened with. Created before the first navigation (see
 * provideSupabase), it leaves the address clean, so the code is not kept in the history and a
 * reload does not use it again.
 */
export const SIGN_IN_CALLBACK = new InjectionToken<SignInCallback | null>('SIGN_IN_CALLBACK', {
  providedIn: 'root',
  factory: () => {
    const win = inject(DOCUMENT).defaultView;
    if (!win) {
      return null;
    }
    const callback = parseCallback(new URL(win.location.href));
    if (callback) {
      win.history.replaceState(win.history.state, '', CALLBACK_PATH);
    }
    return callback;
  },
});
