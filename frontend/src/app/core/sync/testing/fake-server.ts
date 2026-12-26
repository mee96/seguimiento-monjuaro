import { SyncTransport, TransportError, TransportResult, WriteResponse } from '../sync-transport';
import { DAY_CHILD_TABLES, JsonObject, JsonValue, SyncTable } from '../sync-types';

type Call = 'insert' | 'save' | 'remove' | 'readById' | 'readByKey' | 'list' | 'readInsertedRow';

/**
 * The database's own unique rules and column defaults, written here from the migrations and
 * not taken from the engine's NATURAL_KEYS, so a mistake there shows up in the tests.
 * where: the rule only binds rows matching it (a partial index).
 */
const UNIQUE: Partial<Record<SyncTable, { columns: string[]; where?: JsonObject }>> = {
  profile: { columns: [] },
  programme: { columns: [], where: { active: true } },
  planned_dose: { columns: ['prescription_id', 'planned_on'] },
  administration: { columns: ['planned_dose_id'] },
  measurement_zone: { columns: ['name', 'side'] },
  measurement_session: { columns: ['measured_on'] },
  measurement_value: { columns: ['zone_id', 'measured_on'] },
  diary_day: { columns: ['local_date'] },
  diary_section: { columns: ['day_id', 'section'] },
  diary_symptom: { columns: ['day_id', 'category', 'kind'] },
};

/** The foreign keys, from the migrations (not from the engine's REFERENCES). */
const FOREIGN_KEYS: Partial<Record<SyncTable, [string, SyncTable][]>> = {
  planned_dose: [['prescription_id', 'prescription']],
  administration: [
    ['prescription_id', 'prescription'],
    ['planned_dose_id', 'planned_dose'],
  ],
  body_reading: [['device_id', 'device']],
  measurement_value: [
    ['zone_id', 'measurement_zone'],
    ['session_id', 'measurement_session'],
  ],
  diary_section: [['day_id', 'diary_day']],
  diary_symptom: [['day_id', 'diary_day']],
};

const DEFAULTS: Partial<Record<SyncTable, JsonObject>> = {
  programme: { active: true },
  measurement_zone: { side: 'none' },
};

function matches(row: JsonObject, filter: JsonObject): boolean {
  return Object.entries(filter).every(([k, v]) => (row[k] ?? null) === (v as JsonValue));
}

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
  /**
   * As before the 42501 check (S-01): the session's TOTP is too old, so RLS hides every row
   * and the write functions answer as if none existed.
   */
  hidden = false;
  /** The old row of every change and delete, as private.change_log keeps it. */
  readonly history: { table: SyncTable; id: string; oldRow: JsonObject }[] = [];
  /** The next successful insert answers without its row, as PostgREST can when RLS hides it. */
  blankInsertAnswer = false;

  /** The next `call` fails with `error`. With afterApply, it is applied first and its answer lost. */
  failNext(call: Call, error: Partial<TransportError>, afterApply = false): void {
    this.failures.push({
      call,
      error: {
        httpStatus: error.httpStatus ?? 400,
        code: error.code ?? null,
        ...(error.deletedId ? { deletedId: true } : {}),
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
    this.history.push({ table, id, oldRow: row });
    this.rows(table).set(id, { ...row, ...changes, version: (row['version'] as number) + 1 });
  }

  seed(table: SyncTable, row: JsonObject): void {
    this.rows(table).set(row['id'] as string, { version: 1, ...row });
  }

  /** Whether a reference column of the row points to a row that does not exist. */
  private missingParent(table: SyncTable, row: JsonObject): boolean {
    return (FOREIGN_KEYS[table] ?? []).some(([column, parent]) => {
      const id = row[column];
      return typeof id === 'string' && !this.rows(parent).has(id);
    });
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
        error: { httpStatus: 409, code: '23505', deletedId: true },
      };
    }
    if (rows.has(id)) {
      return { ok: false, error: { httpStatus: 409, code: '23505' } };
    }
    const full: JsonObject = { ...DEFAULTS[table], ...row };
    const rule = UNIQUE[table];
    if (
      rule &&
      (!rule.where || matches(full, rule.where)) &&
      [...rows.values()].some(
        (r) =>
          (!rule.where || matches(r, rule.where)) &&
          rule.columns.every((k) => (r[k] ?? null) === (full[k] ?? null)),
      )
    ) {
      return { ok: false, error: { httpStatus: 409, code: '23505' } };
    }
    if (this.missingParent(table, full)) {
      return { ok: false, error: { httpStatus: 409, code: '23503' } };
    }
    const stored = { ...full, version: 1 };
    rows.set(id, stored);
    this.bumpDay(table, stored);
    if (failure) {
      return { ok: false, error: failure.error };
    }
    if (this.blankInsertAnswer) {
      this.blankInsertAnswer = false;
      return { ok: true, value: null };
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
    const row = this.hidden ? null : (rows.get(id) ?? null);
    let response: WriteResponse;
    if (this.ops.has(opId) && !this.hidden) {
      response = { status: 'applied', row, parent: null };
    } else if (!row) {
      response = { status: 'not_found', row: null, parent: null };
    } else if (row['version'] !== baseVersion) {
      response = { status: 'conflict', row, parent: null };
    } else if (this.missingParent(table, { ...row, ...changes })) {
      return { ok: false, error: { httpStatus: 409, code: '23503' } };
    } else {
      const next = { ...row, ...changes, version: baseVersion + 1 };
      this.history.push({ table, id, oldRow: row });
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
    const row = this.hidden ? null : (rows.get(id) ?? null);
    let response: WriteResponse;
    if (this.ops.has(opId) && !this.hidden) {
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
    return { ok: true, value: this.hidden ? null : (this.rows(table).get(id) ?? null) };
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

  async readInsertedRow(table: SyncTable, id: string): Promise<TransportResult<JsonObject | null>> {
    this.calls.push({ call: 'readInsertedRow', table, id });
    const failure = this.takeFailure('readInsertedRow');
    if (failure) {
      return { ok: false, error: failure.error };
    }
    const first = this.history.find((h) => h.table === table && h.id === id);
    return { ok: true, value: this.hidden ? null : (first?.oldRow ?? null) };
  }

  async readByKey(table: SyncTable, key: JsonObject): Promise<TransportResult<JsonObject | null>> {
    this.calls.push({ call: 'readByKey', table, id: null });
    const failure = this.takeFailure('readByKey');
    if (failure) {
      return { ok: false, error: failure.error };
    }
    const match = [...this.rows(table).values()].find((r) => matches(r, key));
    return { ok: true, value: this.hidden ? null : (match ?? null) };
  }
}
