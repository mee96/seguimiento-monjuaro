import { TransportError } from './sync-transport';
import { DAY_CHILD_TABLES, OpKind, SyncTable } from './sync-types';

/** What to do after a failed request. */
export type ErrorAction =
  /** Nothing reached the database, or it rolled back: send again with the same opId. */
  | { readonly kind: 'retry' }
  /** A section or symptom whose day is not on the server (yet): a few more tries, then failed. */
  | { readonly kind: 'retry-limited' }
  /** The access token expired: refresh the session once, then send again. */
  | { readonly kind: 'refresh' }
  /** The session is another user's, or there is none: she has to sign in as the owner. */
  | { readonly kind: 'pause-sign-in' }
  /** Refused by RLS or the MFA policy: a new TOTP is needed. */
  | { readonly kind: 'pause-totp' }
  /** A unique rule on insert: find out whether it is a retry, a deleted id or a duplicate. */
  | { readonly kind: 'unique' }
  /** A retry will not help. Kept and shown with its code. */
  | { readonly kind: 'fail'; readonly code: string };

/** Errors after which the transaction rolled back and the same operation can be sent again. */
const TRANSIENT_SQLSTATES = new Set([
  '40P01', // deadlock_detected
  '40001', // serialization_failure
  '55P03', // lock_not_available
  '57014', // query_canceled (statement timeout)
  '57P01', // admin_shutdown
  '57P03', // cannot_connect_now
  '53300', // too_many_connections
]);

/**
 * Errors a retry will not fix even when they come with a 5xx: bad data (22), a broken rule
 * (23), a bad request (42), a raised exception (P0) or an answer the app cannot read.
 */
function isPermanent(code: string): boolean {
  return /^(22|23|42|P0)/.test(code) || code === 'malformed-response';
}

/** PostgREST codes for an expired or invalid access token. */
const JWT_CODES = new Set(['PGRST301', 'PGRST302', 'PGRST303']);

/** How many times a section or symptom is tried while its day does not exist on the server. */
export const MISSING_DAY_ATTEMPTS = 5;

export function classifyError(error: TransportError, kind: OpKind, table: SyncTable): ErrorAction {
  const { httpStatus, code } = error;
  if (code === 'wrong-user' || code === 'no-session') {
    return { kind: 'pause-sign-in' };
  }
  if (httpStatus === 0 || httpStatus === 408 || httpStatus === 429) {
    return { kind: 'retry' };
  }
  if (code && (TRANSIENT_SQLSTATES.has(code) || code.startsWith('08'))) {
    return { kind: 'retry' };
  }
  if (httpStatus === 401 || (code && JWT_CODES.has(code))) {
    return { kind: 'refresh' };
  }
  if (code === '42501') {
    return { kind: 'pause-totp' };
  }
  if (code === '23505' && kind === 'insert') {
    return { kind: 'unique' };
  }
  if (code === '23503' && kind === 'insert' && DAY_CHILD_TABLES.includes(table)) {
    return { kind: 'retry-limited' };
  }
  if (httpStatus >= 500 && !(code && isPermanent(code))) {
    return { kind: 'retry' };
  }
  return { kind: 'fail', code: code ?? String(httpStatus) };
}

/** 1 s, 2 s, 4 s … each between 75 % and 125 % of that value, and never more than 5 min. */
export function backoffMs(attempts: number, random: () => number): number {
  const base = Math.min(300_000, 1000 * 2 ** Math.max(0, attempts - 1));
  return Math.min(300_000, Math.round(base * (0.75 + random() * 0.5)));
}

/** A 23505 because the id was used by a row that was deleted. */
export function isDeletedIdError(error: TransportError): boolean {
  return error.code === '23505' && error.deletedId === true;
}
