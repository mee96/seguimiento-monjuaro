import type { SupabaseClient } from '@supabase/supabase-js';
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

/** Talks to the Data API with the signed-in client. RLS and the MFA policy apply to every call. */
export class SupabaseTransport implements SyncTransport {
  constructor(private readonly loadClient: () => Promise<SupabaseClient>) {}

  private async client(): Promise<SupabaseClient | TransportError> {
    try {
      return await this.loadClient();
    } catch {
      return { httpStatus: 0, code: null };
    }
  }

  private signal(): AbortSignal {
    return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  }

  async insert(table: SyncTable, row: JsonObject): Promise<TransportResult<JsonObject | null>> {
    const client = await this.client();
    if (!('from' in client)) {
      return { ok: false, error: client };
    }
    const { data, error, status } = await client
      .from(table)
      .insert(row)
      .select()
      .abortSignal(this.signal());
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
    const client = await this.client();
    if (!('rpc' in client)) {
      return { ok: false, error: client };
    }
    const { data, error, status } = await client.rpc(name, args).abortSignal(this.signal());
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

  async list(table: SyncTable, filter: JsonObject): Promise<TransportResult<JsonObject[]>> {
    const client = await this.client();
    if (!('from' in client)) {
      return { ok: false, error: client };
    }
    let query = client.from(table).select('*');
    for (const [column, value] of Object.entries(filter)) {
      query =
        value === null
          ? query.is(column, null)
          : query.eq(column, value as string | number | boolean);
    }
    const { data, error, status } = await query
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .abortSignal(this.signal());
    if (error) {
      return { ok: false, error: toError(error, status) };
    }
    return { ok: true, value: Array.isArray(data) ? data.filter(isObject) : [] };
  }

  async readByKey(table: SyncTable, key: JsonObject): Promise<TransportResult<JsonObject | null>> {
    const client = await this.client();
    if (!('from' in client)) {
      return { ok: false, error: client };
    }
    let query = client.from(table).select('*');
    const local: [string, JsonValue][] = [];
    for (const [column, value] of Object.entries(key)) {
      if (!isIdColumn(column)) {
        local.push([column, value]);
      } else if (value === null) {
        query = query.is(column, null);
      } else {
        query = query.eq(column, value as string);
      }
    }
    const { data, error, status } = await query.abortSignal(this.signal());
    if (error) {
      return { ok: false, error: toError(error, status) };
    }
    const rows = Array.isArray(data) ? data.filter(isObject) : [];
    const match = rows.find((row) => local.every(([c, v]) => sameValue(row[c], v)));
    return { ok: true, value: match ?? null };
  }
}
