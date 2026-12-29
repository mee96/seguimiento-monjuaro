/** Tables the app writes through the outbox. Must match private.writable_table() on the server. */
export const SYNC_TABLES = [
  'profile',
  'programme',
  'prescription',
  'planned_dose',
  'administration',
  'device',
  'body_reading',
  'measurement_zone',
  'measurement_session',
  'measurement_value',
  'diary_day',
  'diary_section',
  'diary_symptom',
] as const;

export type SyncTable = (typeof SYNC_TABLES)[number];

/** Tables whose rows belong to a diary day: a change to one of them bumps the day's version. */
export const DAY_CHILD_TABLES: readonly SyncTable[] = ['diary_section', 'diary_symptom'];

/**
 * Columns of the unique rules other than the id, per table (user_id is implied by RLS). Used to
 * find the server row when two devices created the same thing with different ids.
 */
export const NATURAL_KEYS: Partial<Record<SyncTable, readonly string[]>> = {
  profile: [],
  // Only one active programme per user (partial unique index where active).
  programme: ['active'],
  planned_dose: ['prescription_id', 'planned_on'],
  administration: ['planned_dose_id'],
  measurement_zone: ['name', 'side'],
  measurement_session: ['measured_on'],
  measurement_value: ['zone_id', 'measured_on'],
  diary_day: ['local_date'],
  diary_section: ['day_id', 'section'],
  diary_symptom: ['day_id', 'category', 'kind'],
};

/** A row another row points to through a foreign key. */
export interface RowRef {
  readonly table: SyncTable;
  readonly id: string;
}

/**
 * The foreign keys between the tables, written from the migrations: the column, and the table
 * whose row it points to. An entry is not sent before earlier entries for the rows it points
 * to, and a row is not deleted before earlier entries for the rows that point to it.
 */
export const REFERENCES: Partial<
  Record<SyncTable, readonly { readonly column: string; readonly table: SyncTable }[]>
> = {
  planned_dose: [{ column: 'prescription_id', table: 'prescription' }],
  administration: [
    { column: 'prescription_id', table: 'prescription' },
    { column: 'planned_dose_id', table: 'planned_dose' },
  ],
  body_reading: [{ column: 'device_id', table: 'device' }],
  measurement_value: [
    { column: 'zone_id', table: 'measurement_zone' },
    { column: 'session_id', table: 'measurement_session' },
  ],
  diary_section: [{ column: 'day_id', table: 'diary_day' }],
  diary_symptom: [{ column: 'day_id', table: 'diary_day' }],
};

/** The rows that the reference columns among these values point to. */
export function referencedRows(table: SyncTable, values: JsonObject | null): RowRef[] {
  const refs: RowRef[] = [];
  for (const { column, table: target } of REFERENCES[table] ?? []) {
    const id = values?.[column];
    if (typeof id === 'string' && id !== '') {
      refs.push({ table: target, id });
    }
  }
  return refs;
}

/** Column defaults the database applies when an insert leaves a natural key column out. */
export const NATURAL_KEY_DEFAULTS: Partial<Record<SyncTable, JsonObject>> = {
  programme: { active: true },
  measurement_zone: { side: 'none' },
};

/**
 * Whether an insert is bound by the table's unique rule at all: an inactive programme is not
 * (the index is partial), so a 23505 on it can only be a retry or a deleted id.
 */
export function naturalKeyApplies(table: SyncTable, key: JsonObject): boolean {
  return table !== 'programme' || key['active'] === true;
}

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = Record<string, JsonValue>;

export type OpKind = 'insert' | 'save' | 'delete';

/**
 * pending: waiting to be sent (now or after a backoff).
 * failed: the server rejected it for a reason a retry will not fix. Kept and shown.
 * conflict: the server row is not the one this change was made on. Kept until she chooses.
 */
export type EntryState = 'pending' | 'failed' | 'conflict';

/**
 * changed: the row changed on the server since this device read it.
 * deleted: the row was deleted on the server (or is not visible with a valid session).
 * duplicate: another device created the same thing (same date, slot…) with another id.
 */
export type ConflictType = 'changed' | 'deleted' | 'duplicate';

export interface SyncConflictInfo {
  readonly type: ConflictType;
  /** The server row as read when the conflict was detected; null when there is none. */
  readonly serverRow: JsonObject | null;
  readonly detectedAt: number;
}

export interface OutboxEntry {
  /** Operation id, created once and sent on every retry. */
  readonly opId: string;
  /** Creation order, shared by every tab of this user (given by the store). */
  readonly seq: number;
  /** Bumped by the store on every write, so a late write from another tab cannot undo one. */
  readonly rev: number;
  readonly userId: string;
  readonly kind: OpKind;
  readonly table: SyncTable;
  readonly rowId: string;
  /** Version this change was made on. null for an insert. */
  readonly baseVersion: number | null;
  /** Full row for an insert, changed columns for a save, null for a delete. */
  readonly payload: JsonObject | null;
  /** Diary day of a section or symptom. */
  readonly dayId: string | null;
  /** Rows this entry points to (from the values it sends): their earlier entries go first. */
  readonly parents: readonly RowRef[];
  /** Entries (opIds) that must leave the outbox before this one is sent. */
  readonly dependsOn: readonly string[];
  readonly createdAt: number;
  readonly attempts: number;
  /** Answers saying the day of this section or symptom is not on the server yet (23503). */
  readonly missingDayAttempts: number;
  /** When the session was last refreshed after a 401 for this entry, in any tab; or null. */
  readonly refreshedAt: number | null;
  readonly nextAttemptAt: number;
  readonly state: EntryState;
  /** An error code (SQLSTATE or HTTP status) only, never values. */
  readonly lastError: string | null;
  readonly conflict: SyncConflictInfo | null;
}

/** Why sending is paused. Several can hold at once. */
export type PauseReason = 'needs-totp' | 'needs-sign-in' | 'locked' | 'signing-out';

export interface SyncState {
  readonly pending: number;
  readonly failed: number;
  readonly conflicts: number;
  readonly paused: readonly PauseReason[];
  /** createdAt of the oldest entry not yet confirmed, or null. */
  readonly oldestPendingAt: number | null;
  /** false until the outbox has been read from the device: until then nothing is known. */
  readonly loaded: boolean;
  /**
   * true only when the outbox has been read, no change is being stored and nothing is left:
   * no pending, failed or conflicting entry.
   */
  readonly complete: boolean;
}

/** Before an outbox is open: unknown, so never complete. */
export const EMPTY_SYNC_STATE: SyncState = {
  pending: 0,
  failed: 0,
  conflicts: 0,
  paused: [],
  oldestPendingAt: null,
  loaded: false,
  complete: false,
};

/** What the sign-out screen may show: never values. */
export interface PendingSummaryItem {
  readonly opId: string;
  readonly table: SyncTable;
  readonly rowId: string;
  readonly kind: OpKind;
  readonly createdAt: number;
  readonly state: EntryState;
  /** The revision she is shown; discardFailed only drops this revision. */
  readonly rev: number;
  /** The error code of a failed change (never a message or a value). */
  readonly lastError: string | null;
}

export interface SyncConflict {
  readonly opId: string;
  readonly table: SyncTable;
  readonly kind: OpKind;
  readonly rowId: string;
  readonly type: ConflictType;
  /**
   * The revision she is shown. A choice is only applied to this revision: if the conflict
   * changed since (another tab, a newer server version), the choice is refused.
   */
  readonly rev: number;
  /** The change kept on this device. */
  readonly local: JsonObject | null;
  readonly server: JsonObject | null;
}

/** A row the server confirmed, for the screens to refresh what they show. null row: deleted. */
/** A version step that this device's own change made on the server. */
export interface VersionStep {
  readonly from: number;
  readonly to: number;
}

export interface ConfirmedChange {
  readonly table: SyncTable;
  readonly rowId: string;
  readonly row: JsonObject | null;
  /**
   * Set only when the answer proves that this change moved the row from one version to the
   * next (the rule the engine uses to rebase). A form still open on `from` may move to `to`;
   * with null, or another `from`, it keeps its version and the server reports any conflict.
   */
  readonly ownStep: VersionStep | null;
  /** The same for the day of a section or symptom, when its step is proven to be this one. */
  readonly parent: { readonly id: string; readonly ownStep: VersionStep } | null;
}

export class SyncError extends Error {
  constructor(
    readonly code:
      | 'not-found'
      | 'not-a-conflict'
      | 'conflict-changed'
      | 'cannot-keep-mine'
      | 'closed'
      | 'signing-out'
      | 'not-failed'
      | 'has-dependents'
      | 'not-signing-out'
      | 'cannot-check-server',
  ) {
    super(code);
    this.name = 'SyncError';
  }
}
