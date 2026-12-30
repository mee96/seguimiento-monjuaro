import { SessionStore } from '../supabase/session-storage';

/** Which account this device is signed in to. No token and no email. */
export const ACCOUNT_KEY = 'monjuaro-account';

export interface StoredAccount {
  /** The Firebase user. */
  readonly uid: string;
  /** The owner of the rows in the database. */
  readonly account: string;
}

export function readStoredAccount(store: SessionStore): StoredAccount | null {
  try {
    const value: unknown = JSON.parse(store.getItem(ACCOUNT_KEY) ?? 'null');
    if (typeof value !== 'object' || value === null || !('uid' in value) || !('account' in value)) {
      return null;
    }
    const { uid, account } = value;
    return typeof uid === 'string' && uid && typeof account === 'string' && account
      ? { uid, account }
      : null;
  } catch {
    return null;
  }
}

/**
 * The account id this device holds, without the network. Only to open that account's outbox and
 * to know, while the server cannot be reached, that there is a session: the server checks every
 * request.
 */
export function readStoredUserId(store: SessionStore): string | null {
  return readStoredAccount(store)?.account ?? null;
}
