import { SyncTransport, TransportError, TransportResult, WriteResponse } from '../sync-transport';
import { DAY_CHILD_TABLES, JsonObject, NATURAL_KEYS, SyncTable } from '../sync-types';

type Call = 'insert' | 'save' | 'remove' | 'readById' | 'readByKey' | 'list';

/**
 * A small in-memory imitation of the server contract (P8): versions, op ids, deleted ids,
 * unique rules and the day bump of sections and symptoms. Failures can be queued per call.
 */
export class FakeServer implements SyncTransport {
  readonly tables = new Map<SyncTable, Map<string, JsonObject>>();
  readonly ops = new Map<string, { kind: 'save' | 'delete'; id: string }>();
  readonly deletedIds = new Set<string>();
  readonly calls: { call: Call; table: SyncTable; id: string | null; opId?: string }[] = [];
  private readonly failures: { call: Call; error: TransportError; afterApply: boolean }[] = [];

  /** The next `call` fails with `error`. With afterApply, it is applied first and its answer lost. */
  failNext(call: Call, error: Partial<TransportError>, afterApply = false): void {
    this.failures.push({
      call,
      error: {
        httpStatus: error.httpStatus ?? 400,
        code: error.code ?? null,
        message: error.message ?? null,
      },
      afterApply,
    });
  }

  rows(table: SyncTable): Map<string, JsonObject> {
    let rows = this.tables.get(table);
    if (!rows) {
      rows = new Map();
      this.tables.set(table, rows);
    }
    return rows;
  }

  /** Another device writes directly, as save_change would. */
  touch(table: SyncTable, id: string, changes: JsonObject): void {
    const row = this.rows(table).get(id);
    if (!row) {
      throw new Error('no row');
    }
    this.rows(table).set(id, { ...row, ...changes, version: (row['version'] as number) + 1 });
  }

  seed(table: SyncTable, row: JsonObject): void {
    this.rows(table).set(row['id'] as string, { version: 1, ...row });
  }

  private takeFailure(call: Call): { error: TransportError; afterApply: boolean } | null {
    const index = this.failures.findIndex((f) => f.call === call);
    return index === -1 ? null : this.failures.splice(index, 1)[0];
  }

  private bumpDay(table: SyncTable, row: JsonObject): WriteResponse['parent'] {
    if (!DAY_CHILD_TABLES.includes(table)) {
      return null;
    }
    const dayId = row['day_id'] as string;
    const day = this.rows('diary_day').get(dayId);
    if (!day) {
      return null;
    }
    const version = (day['version'] as number) + 1;
    this.rows('diary_day').set(dayId, { ...day, version });
    return { table: 'diary_day', id: dayId, version };
  }

  async insert(table: SyncTable, row: JsonObject): Promise<TransportResult<JsonObject | null>> {
    const id = row['id'] as string;
    this.calls.push({ call: 'insert', table, id });
    const failure = this.takeFailure('insert');
    if (failure && !failure.afterApply) {
      return { ok: false, error: failure.error };
    }
    const rows = this.rows(table);
    if (this.deletedIds.has(id)) {
      return {
        ok: false,
        error: { httpStatus: 409, code: '23505', message: 'id belongs to a deleted row' },
      };
    }
    if (rows.has(id)) {
      return {
        ok: false,
        error: { httpStatus: 409, code: '23505', message: 'duplicate key value' },
      };
    }
    const keys = NATURAL_KEYS[table];
    if (
      keys &&
      keys.length > 0 &&
      [...rows.values()].some((r) => keys.every((k) => r[k] === row[k]))
    ) {
      return {
        ok: false,
        error: { httpStatus: 409, code: '23505', message: 'duplicate key value' },
      };
    }
    if (DAY_CHILD_TABLES.includes(table) && !this.rows('diary_day').has(row['day_id'] as string)) {
      return {
        ok: false,
        error: { httpStatus: 409, code: '23503', message: 'violates foreign key' },
      };
    }
    const stored = { ...row, version: 1 };
    rows.set(id, stored);
    this.bumpDay(table, stored);
    if (failure) {
      return { ok: false, error: failure.error };
    }
    return { ok: true, value: stored };
  }

  async save(
    table: SyncTable,
    id: string,
    baseVersion: number,
    opId: string,
    changes: JsonObject,
  ): Promise<TransportResult<WriteResponse>> {
    this.calls.push({ call: 'save', table, id, opId });
    const failure = this.takeFailure('save');
    if (failure && !failure.afterApply) {
      return { ok: false, error: failure.error };
    }
    const rows = this.rows(table);
    const row = rows.get(id) ?? null;
    let response: WriteResponse;
    if (this.ops.has(opId)) {
      response = { status: 'applied', row, parent: null };
    } else if (!row) {
      response = { status: 'not_found', row: null, parent: null };
    } else if (row['version'] !== baseVersion) {
      response = { status: 'conflict', row, parent: null };
    } else {
      const next = { ...row, ...changes, version: baseVersion + 1 };
      rows.set(id, next);
      this.ops.set(opId, { kind: 'save', id });
      response = { status: 'saved', row: next, parent: this.bumpDay(table, next) };
    }
    if (failure) {
      return { ok: false, error: failure.error };
    }
    return { ok: true, value: response };
  }

  async remove(
    table: SyncTable,
    id: string,
    baseVersion: number,
    opId: string,
  ): Promise<TransportResult<WriteResponse>> {
    this.calls.push({ call: 'remove', table, id, opId });
    const failure = this.takeFailure('remove');
    if (failure && !failure.afterApply) {
      return { ok: false, error: failure.error };
    }
    const rows = this.rows(table);
    const row = rows.get(id) ?? null;
    let response: WriteResponse;
    if (this.ops.has(opId)) {
      response = { status: 'applied', row: null, parent: null };
    } else if (!row) {
      response = { status: 'gone', row: null, parent: null };
    } else if (row['version'] !== baseVersion) {
      response = { status: 'conflict', row, parent: null };
    } else {
      rows.delete(id);
      this.deletedIds.add(id);
      this.ops.set(opId, { kind: 'delete', id });
      response = { status: 'deleted', row: null, parent: this.bumpDay(table, row) };
    }
    if (failure) {
      return { ok: false, error: failure.error };
    }
    return { ok: true, value: response };
  }

  async readById(table: SyncTable, id: string): Promise<TransportResult<JsonObject | null>> {
    this.calls.push({ call: 'readById', table, id });
    const failure = this.takeFailure('readById');
    if (failure) {
      return { ok: false, error: failure.error };
    }
    return { ok: true, value: this.rows(table).get(id) ?? null };
  }

  async list(table: SyncTable, filter: JsonObject): Promise<TransportResult<JsonObject[]>> {
    this.calls.push({ call: 'list', table, id: null });
    const failure = this.takeFailure('list');
    if (failure) {
      return { ok: false, error: failure.error };
    }
    const rows = [...this.rows(table).values()].filter((r) =>
      Object.entries(filter).every(([k, v]) => r[k] === v),
    );
    return { ok: true, value: rows.map((r) => structuredClone(r)) };
  }

  async readByKey(table: SyncTable, key: JsonObject): Promise<TransportResult<JsonObject | null>> {
    this.calls.push({ call: 'readByKey', table, id: null });
    const failure = this.takeFailure('readByKey');
    if (failure) {
      return { ok: false, error: failure.error };
    }
    const match = [...this.rows(table).values()].find((r) =>
      Object.entries(key).every(([k, v]) => r[k] === v),
    );
    return { ok: true, value: match ?? null };
  }
}
