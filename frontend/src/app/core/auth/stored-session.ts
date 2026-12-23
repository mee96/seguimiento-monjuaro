import { SessionStore } from '../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { AuthMethodEntry } from './totp-age';

export interface StoredClaims {
  readonly aal: string | null;
  readonly amr: readonly (AuthMethodEntry | string)[];
}

/**
 * Reads the assurance level and authentication methods of the session this device holds,
 * without the network and without checking the signature. Only for deciding what to show
 * while the server cannot be reached: the server still checks every request (P2). Never log
 * the stored value or the token.
 */
export function readStoredClaims(store: SessionStore): StoredClaims | null {
  try {
    const raw = store.getItem(SESSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const session: unknown = JSON.parse(raw);
    if (typeof session !== 'object' || session === null || !('access_token' in session)) {
      return null;
    }
    const token = session.access_token;
    if (typeof token !== 'string') {
      return null;
    }
    const payload = token.split('.')[1];
    if (!payload) {
      return null;
    }
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const claims: unknown = JSON.parse(json);
    if (typeof claims !== 'object' || claims === null) {
      return null;
    }
    const aal = 'aal' in claims && typeof claims.aal === 'string' ? claims.aal : null;
    const amr = 'amr' in claims && Array.isArray(claims.amr) ? (claims.amr as unknown[]) : [];
    return {
      aal,
      amr: amr.filter(
        (m): m is AuthMethodEntry | string =>
          typeof m === 'string' ||
          (typeof m === 'object' &&
            m !== null &&
            'method' in m &&
            typeof m.method === 'string' &&
            'timestamp' in m &&
            typeof m.timestamp === 'number'),
      ),
    };
  } catch {
    return null;
  }
}
