import { JsonObject, SyncTable } from './sync-types';

export interface ParentRef {
  readonly table: 'diary_day';
  readonly id: string;
  readonly version: number;
}

/** What save_change and delete_row return (P8). */
export interface WriteResponse {
  readonly status: 'saved' | 'applied' | 'deleted' | 'gone' | 'conflict' | 'not_found';
  readonly row: JsonObject | null;
  readonly parent: ParentRef | null;
}

/**
 * A failed request. httpStatus 0 means no answer (no network, timeout). code is the SQLSTATE
 * or PostgREST code. The server's message is never kept, because it can quote a value: the
 * transport only says whether it was the "id belongs to a deleted row" 23505.
 */
export interface TransportError {
  readonly httpStatus: number;
  readonly code: string | null;
  readonly deletedId?: boolean;
}

export type TransportResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: TransportError };

/** The calls the sync engine makes. One implementation talks to Supabase; tests use a fake. */
export interface SyncTransport {
  /** Direct insert with the client id. value is the new row. */
  insert(table: SyncTable, row: JsonObject): Promise<TransportResult<JsonObject | null>>;
  save(
    table: SyncTable,
    id: string,
    baseVersion: number,
    opId: string,
    changes: JsonObject,
  ): Promise<TransportResult<WriteResponse>>;
  remove(
    table: SyncTable,
    id: string,
    baseVersion: number,
    opId: string,
  ): Promise<TransportResult<WriteResponse>>;
  /** The row with this id, or null when none is visible. */
  readById(table: SyncTable, id: string): Promise<TransportResult<JsonObject | null>>;
  /**
   * A transport that only sends as this user, or fails with code 'wrong-user'. Optional: a
   * transport without it (the test fake) sends as whoever it is.
   */
  forOwner?(userId: string): SyncTransport;
  /**
   * The oldest row the history (change_log_view) keeps for this id, that is the row as it
   * was before its first change of data, or null when its data never changed.
   */
  readInsertedRow(table: SyncTable, id: string): Promise<TransportResult<JsonObject | null>>;
  /** Every visible row matching every column of filter, oldest first, all pages. */
  list(table: SyncTable, filter: JsonObject): Promise<TransportResult<JsonObject[]>>;
  /**
   * The row matching every column of key, or null. Only id columns go to the server; the other
   * columns (a symptom, a body zone, a date) are compared on the device, so they never appear
   * in a URL or a request log.
   */
  readByKey(table: SyncTable, key: JsonObject): Promise<TransportResult<JsonObject | null>>;
}
