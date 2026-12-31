import type { SupabaseClient } from '@supabase/supabase-js';
import { toAuthFailure } from '../auth/auth-failure';
import {
  ParentRef,
  SyncTransport,
  TransportError,
  TransportResult,
  WriteResponse,
} from './sync-transport';
import { JsonObject, JsonValue, SyncTable } from './sync-types';

/** A request with no answer after this long counts as a network failure and is retried. */
export const REQUEST_TIMEOUT_MS = 15_000;

interface PostgrestLikeError {
  readonly code?: string;
  readonly message?: string;
}

/** The server raises this message (23505) when an id was used by a row that was deleted. */
const DELETED_ID_MESSAGE = 'id belongs to a deleted row';

function toError(error: PostgrestLikeError | null, status: number): TransportError {
  const code = error?.code ? error.code : null;
  // supabase-js reports a fetch that never got an answer with status 0. The message is read
  // here once and dropped: it can quote the value that was refused.
  const deletedId = code === '23505' && (error?.message ?? '').includes(DELETED_ID_MESSAGE);
  return deletedId ? { httpStatus: status, code, deletedId } : { httpStatus: status, code };
}

/** Columns safe to send as filters: ids say nothing about her health. */
function isIdColumn(column: string): boolean {
  return column === 'id' || column.endsWith('_id');
}

function sameValue(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toParent(value: unknown): ParentRef | null {
  if (
    isObject(value) &&
    value['table'] === 'diary_day' &&
    typeof value['id'] === 'string' &&
    typeof value['version'] === 'number'
  ) {
    return { table: 'diary_day', id: value['id'], version: value['version'] };
  }
  return null;
}

const STATUSES: readonly WriteResponse['status'][] = [
  'saved',
  'applied',
  'deleted',
  'gone',
  'conflict',
  'not_found',
];

function toWriteResponse(data: unknown): WriteResponse | null {
  if (!isObject(data)) {
    return null;
  }
  const status = data['status'];
  if (typeof status !== 'string' || !STATUSES.includes(status as WriteResponse['status'])) {
    return null;
  }
  const row = data['row'];
  return {
    status: status as WriteResponse['status'],
    row: isObject(row) ? row : null,
    parent: toParent(data['parent']),
  };
}

const MALFORMED: TransportResult<never> = {
  ok: false,
  error: { httpStatus: 200, code: 'malformed-response' },
};

/** Rows per request when reading a table; the Data API returns at most max_rows (1000) at once. */
export const PAGE_SIZE = 1000;

interface Bound {
  readonly client: SupabaseClient;
  /** The access token of the session checked for this request, sent with it explicitly. */
  readonly auth: string;
}

/** The account that is signed in and a valid token of it, read together. */
export interface RequestCredentials {
  readonly userId: string;
  readonly token: string;
}

/** A request builder of supabase-js: each one can carry its own Authorization header. */
interface WithHeader<T> {
  setHeader(name: string, value: string): T;
}

/**
 * Talks to the Data API with the token of the signed-in account. RLS applies to every call.
 * A transport made with forOwner() sends each request with the access token of the session it
 * checked just before, and only when that session belongs to the owner: a sign-in of another
 * user in between cannot make the request run as that user.
 */
export class SupabaseTransport implements SyncTransport {
  constructor(
    private readonly loadClient: () => Promise<SupabaseClient>,
    private readonly credentials: () => Promise<RequestCredentials | null>,
    private readonly owner: string | null = null,
  ) {}

  forOwner(userId: string): SupabaseTransport {
    return new SupabaseTransport(this.loadClient, this.credentials, userId);
  }

  private async bind(): Promise<Bound | TransportError> {
    let client: SupabaseClient;
    let session: RequestCredentials | null;
    try {
      client = await this.loadClient();
    } catch {
      return { httpStatus: 0, code: null };
    }
    try {
      session = await this.credentials();
    } catch (error) {
      // Without a network an expired token cannot be renewed: the request waits.
      return toAuthFailure(error).kind === 'network'
        ? { httpStatus: 0, code: null }
        : { httpStatus: 401, code: 'no-session' };
    }
    if (!session) {
      return { httpStatus: 401, code: 'no-session' };
    }
    if (this.owner !== null && session.userId !== this.owner) {
      return { httpStatus: 401, code: 'wrong-user' };
    }
    return { client, auth: `Bearer ${session.token}` };
  }

  private signal(): AbortSignal {
    return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  }

  private authed<T extends WithHeader<T>>(bound: Bound, builder: T): T {
    return builder.setHeader('Authorization', bound.auth);
  }

  async insert(table: SyncTable, row: JsonObject): Promise<TransportResult<JsonObject | null>> {
    const bound = await this.bind();
    if (!('client' in bound)) {
      return { ok: false, error: bound };
    }
    const { data, error, status } = await this.authed(
      bound,
      bound.client.from(table).insert(row).select(),
    ).abortSignal(this.signal());
    if (error) {
      return { ok: false, error: toError(error, status) };
    }
    const first: unknown = Array.isArray(data) ? data[0] : null;
    return { ok: true, value: isObject(first) ? first : null };
  }

  private async rpc(
    name: string,
    args: Record<string, JsonValue>,
  ): Promise<TransportResult<WriteResponse>> {
    const bound = await this.bind();
    if (!('client' in bound)) {
      return { ok: false, error: bound };
    }
    const { data, error, status } = await this.authed(
      bound,
      bound.client.rpc(name, args),
    ).abortSignal(this.signal());
    if (error) {
      return { ok: false, error: toError(error, status) };
    }
    const response = toWriteResponse(data);
    return response ? { ok: true, value: response } : MALFORMED;
  }

  save(
    table: SyncTable,
    id: string,
    baseVersion: number,
    opId: string,
    changes: JsonObject,
  ): Promise<TransportResult<WriteResponse>> {
    return this.rpc('save_change', {
      table_name: table,
      id,
      base_version: baseVersion,
      op_id: opId,
      changes,
    });
  }

  remove(
    table: SyncTable,
    id: string,
    baseVersion: number,
    opId: string,
  ): Promise<TransportResult<WriteResponse>> {
    return this.rpc('delete_row', {
      table_name: table,
      id,
      base_version: baseVersion,
      op_id: opId,
    });
  }

  readById(table: SyncTable, id: string): Promise<TransportResult<JsonObject | null>> {
    return this.readByKey(table, { id });
  }

  /**
   * Every row matching filter, page by page, so no row is left out when there are more than
   * the server returns at once. Ordered by created_at and id, which keeps the pages stable.
   */
  private async readAll(
    table: SyncTable,
    filter: JsonObject,
  ): Promise<TransportResult<JsonObject[]>> {
    const bound = await this.bind();
    if (!('client' in bound)) {
      return { ok: false, error: bound };
    }
    const rows: JsonObject[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      let query = bound.client.from(table).select('*');
      for (const [column, value] of Object.entries(filter)) {
        query =
          value === null
            ? query.is(column, null)
            : query.eq(column, value as string | number | boolean);
      }
      const { data, error, status } = await this.authed(
        bound,
        query
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + PAGE_SIZE - 1),
      ).abortSignal(this.signal());
      if (error) {
        return { ok: false, error: toError(error, status) };
      }
      const page = Array.isArray(data) ? data.filter(isObject) : [];
      rows.push(...page);
      if (page.length < PAGE_SIZE) {
        return { ok: true, value: rows };
      }
    }
  }

  async readInsertedRow(table: SyncTable, id: string): Promise<TransportResult<JsonObject | null>> {
    const bound = await this.bind();
    if (!('client' in bound)) {
      return { ok: false, error: bound };
    }
    // Only the id and the table name go in the URL. The server orders and returns one entry,
    // the oldest, so no page limit can leave it out.
    const { data, error, status } = await this.authed(
      bound,
      bound.client
        .from('change_log_view')
        .select('table_name, old_version, old_row')
        .eq('record_id', id)
        .eq('table_name', table)
        .order('old_version', { ascending: true })
        .order('changed_at', { ascending: true })
        .limit(1),
    ).abortSignal(this.signal());
    if (error) {
      return { ok: false, error: toError(error, status) };
    }
    // At most one entry, and exactly the shape asked for; anything else is not trusted.
    if (!Array.isArray(data) || data.length > 1) {
      return MALFORMED;
    }
    if (data.length === 0) {
      return { ok: true, value: null };
    }
    const [first] = data as unknown[];
    if (
      !isObject(first) ||
      first['table_name'] !== table ||
      typeof first['old_version'] !== 'number' ||
      !isObject(first['old_row'])
    ) {
      return MALFORMED;
    }
    return { ok: true, value: first['old_row'] };
  }

  list(table: SyncTable, filter: JsonObject): Promise<TransportResult<JsonObject[]>> {
    return this.readAll(table, filter);
  }

  async readByKey(table: SyncTable, key: JsonObject): Promise<TransportResult<JsonObject | null>> {
    const server: JsonObject = {};
    const local: [string, JsonValue][] = [];
    for (const [column, value] of Object.entries(key)) {
      if (isIdColumn(column)) {
        server[column] = value;
      } else {
        local.push([column, value]);
      }
    }
    const result = await this.readAll(table, server);
    if (!result.ok) {
      return result;
    }
    const match = result.value.find((row) => local.every(([c, v]) => sameValue(row[c], v)));
    return { ok: true, value: match ?? null };
  }
}
