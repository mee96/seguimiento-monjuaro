import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { SESSION_STORE } from '../supabase/session-storage';
import { AuthFailureKind } from './auth-failure';

/** The web client of the Firebase project in Google. Public: it travels in the address. */
const CLIENT_ID = '452276983560-8bae8t63ia5kfjd0q1f46ri9oe4cm45l.apps.googleusercontent.com';
/** Where Google sends the browser back. It must be in that client's list. */
export const CALLBACK_PATH = '/acceso';
export const REQUEST_KEY = 'monjuaro-google';
const LIFETIME_MS = 10 * 60_000;

export type GoogleAnswer =
  { readonly idToken: string; readonly nonce: string } | { readonly failure: AuthFailureKind };

/** Google sends back only the hash, so the token is useless to who does not have the nonce. */
async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Signs in with Google by leaving the app and coming back (OpenID Connect). It needs no popup,
 * which an installed iPhone app cannot open, and no script from Google in the page.
 */
@Injectable({ providedIn: 'root' })
export class GoogleSignIn {
  private readonly store = inject(SESSION_STORE);
  private readonly window = inject(DOCUMENT).defaultView;

  async leave(): Promise<void> {
    const state = crypto.randomUUID();
    const nonce = crypto.randomUUID() + crypto.randomUUID();
    this.store.setItem(REQUEST_KEY, JSON.stringify({ state, nonce, at: Date.now() }));
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: this.window?.location.origin + CALLBACK_PATH,
      response_type: 'id_token',
      scope: 'openid email profile',
      state,
      nonce: await sha256(nonce),
      prompt: 'select_account',
    }).toString();
    this.window?.location.assign(url);
  }

  /**
   * The answer in the address the app was opened with, once. It leaves the address clean, so the
   * token is not kept in the history. An answer this device did not ask for is refused: it could
   * sign her in to somebody else's account.
   */
  take(): GoogleAnswer | null {
    const location = this.window?.location;
    if (!location || location.pathname !== CALLBACK_PATH || !location.hash) {
      return null;
    }
    const answer = new URLSearchParams(location.hash.slice(1));
    const idToken = answer.get('id_token');
    const error = answer.get('error');
    if (!idToken && !error) {
      return null;
    }
    this.window.history.replaceState(this.window.history.state, '', CALLBACK_PATH);
    const request = this.takeRequest();
    if (!request || answer.get('state') !== request.state) {
      return { failure: 'unexpected' };
    }
    if (!idToken) {
      return { failure: error === 'access_denied' ? 'cancelled' : 'unexpected' };
    }
    return { idToken, nonce: request.nonce };
  }

  private takeRequest(): { state: string; nonce: string } | null {
    try {
      const { state, nonce, at } = JSON.parse(this.store.getItem(REQUEST_KEY) ?? '');
      const fresh = typeof at === 'number' && Date.now() - at < LIFETIME_MS;
      return fresh && typeof state === 'string' && typeof nonce === 'string'
        ? { state, nonce }
        : null;
    } catch {
      return null;
    } finally {
      this.store.removeItem(REQUEST_KEY);
    }
  }
}
