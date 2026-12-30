import { backoffMs, classifyError, isDeletedIdError, MISSING_DAY_ATTEMPTS } from './classify';
import { NewOutboxEntry, OutboxStore, OutboxWrite } from './outbox-store';
import {
  ParentRef,
  SyncTransport,
  TransportError,
  TransportResult,
  WriteResponse,
} from './sync-transport';
import {
  ConfirmedChange,
  ConflictType,
  DAY_CHILD_TABLES,
  JsonObject,
  JsonValue,
  NATURAL_KEY_DEFAULTS,
  referencedRows,
  RowRef,
  NATURAL_KEYS,
  naturalKeyApplies,
  REFERENCES,
  OpKind,
  OutboxEntry,
  PauseReason,
  PendingSummaryItem,
  SyncConflict,
  SyncError,
  SyncState,
  SyncTable,
} from './sync-types';

/** Whether the session may send: aal2 with a TOTP under 30 days (P2). */
export type GateResult = 'ready' | 'needs-totp' | 'needs-sign-in';

export interface SyncGate {
  check(): Promise<GateResult>;
  /** Refreshes the session (after a 401) and checks again. */
  refresh(): Promise<GateResult>;
}

export interface SyncEngineDeps {
  readonly store: OutboxStore;
  readonly transport: SyncTransport;
  readonly gate: SyncGate;
  readonly now: () => number;
  readonly random: () => number;
  readonly newId: () => string;
  /** Runs fn after ms; returns a function that cancels it. */
  readonly setTimer: (fn: () => void, ms: number) => () => void;
  /**
   * The user of the session the transport would send with right now. When it is not the owner
   * of this outbox, nothing is sent (another user signed in, in this tab or another one).
   */
  readonly currentUserId?: () => string | null;
  /**
   * Runs fn while holding a lock shared by every tab of this user. Without wait, resolves false
   * at once when another tab holds it; with wait, waits for it. Without it, this engine is the
   * only sender.
   */
  readonly sendLock?: (fn: () => Promise<void>, wait: boolean) => Promise<boolean>;
  /**
   * Holds a lock for one sign-out while it is under way, released when it ends, when the
   * engine closes or when the tab goes away. A sign-out mark whose lock nobody holds is left
   * over from a tab that reloaded or closed, and is removed. Without it, every mark counts.
   */
  readonly signOutHold?: SignOutHold;
}

export interface SignOutHold {
  /** Resolves once the lock for this token is held, with the function that releases it. */
  hold(token: string): Promise<() => void>;
  /** The tokens among these whose lock is held now, by any tab. */
  held(tokens: readonly string[]): Promise<string[]>;
}

/** How long a tab waits before trying again when another tab is sending. */
export const LOCK_RETRY_MS = 2000;

/** How many rows keep the version steps this device made (see rememberOwnStep). */
const OWN_STEP_ROWS = 200;

/** After a 401, the session is refreshed at most once per entry in this time, in any tab. */
export const REFRESH_WINDOW_MS = 10 * 60_000;

export interface EnqueueOptions {
  /** Required to save or delete a diary_section or diary_symptom. */
  readonly dayId?: string;
  /**
   * Entries (opIds returned by enqueue*) to wait for: this one is not sent while any of them
   * is still on the device, pending, failed or in conflict. For example, closing a
   * prescription (ends_on) before inserting the one that replaces it.
   */
  readonly dependsOn?: readonly string[];
}

/** @deprecated The old name of EnqueueOptions. */
export type ChildOptions = EnqueueOptions;

function versionOf(row: JsonObject | null): number | null {
  const v = row?.['version'];
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

/** The same server row: both none, or the same id at the same version. */
function sameServerRow(shown: JsonObject | null, current: JsonObject | null): boolean {
  if (!shown || !current) {
    return shown === current;
  }
  const version = versionOf(current);
  return shown['id'] === current['id'] && version !== null && versionOf(shown) === version;
}

/** The natural key of an insert (a day's date, a slot), or null when none applies. */
function naturalKeyOf(entry: OutboxEntry): JsonObject | null {
  const columns = NATURAL_KEYS[entry.table];
  if (!columns || !entry.payload) {
    return null;
  }
  const defaults = NATURAL_KEY_DEFAULTS[entry.table] ?? {};
  const key: JsonObject = {};
  for (const column of columns) {
    key[column] = entry.payload[column] ?? defaults[column] ?? null;
  }
  return naturalKeyApplies(entry.table, key) ? key : null;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/** Whether the server holds the value she sent, allowing for how it writes numbers and times. */
function sameValue(sent: JsonValue | undefined, stored: JsonValue | undefined): boolean {
  const a = sent ?? null;
  const b = stored ?? null;
  if (a === b) {
    return true;
  }
  if (typeof a === 'number' || typeof b === 'number') {
    return a !== null && b !== null && a !== '' && b !== '' && Number(a) === Number(b);
  }
  if (typeof a === 'string' && typeof b === 'string' && ISO_TIME.test(a) && ISO_TIME.test(b)) {
    return Date.parse(a) === Date.parse(b);
  }
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    if (Array.isArray(a) || Array.isArray(b)) {
      return (
        Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((v, i) => sameValue(v, b[i]))
      );
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => sameValue(a[k], b[k]));
  }
  return false;
}

/** Whether a row holds every column of the insert as she sent it. */
function holdsInsert(payload: JsonObject | null, row: JsonObject): boolean {
  return Object.entries(payload ?? {}).every(([column, value]) => sameValue(value, row[column]));
}

/**
 * The outbox and its sender (7.1 to 7.3). One per signed-in user. Every change is stored
 * before it is sent, sent one at a time in creation order, and removed only when the server
 * confirms it or she discards it. Nothing is overwritten: a stale change becomes a conflict.
 */
/** Whether other waits for entry: by dependsOn, or by pointing at the row entry inserts. */
function dependsOnEntry(other: OutboxEntry, entry: OutboxEntry): boolean {
  if (other.dependsOn.includes(entry.opId)) {
    return true;
  }
  if (entry.kind !== 'insert') {
    return false;
  }
  const sameRow = other.table === entry.table && other.rowId === entry.rowId;
  const pointsAt = other.parents.some((p) => p.table === entry.table && p.id === entry.rowId);
  const ofDay = entry.table === 'diary_day' && other.dayId === entry.rowId;
  return sameRow || pointsAt || ofDay;
}

export class SyncEngine {
  private entries: OutboxEntry[] = [];
  private closed = false;
  /** The outbox has been read from the device at least once. */
  private loaded = false;
  /** New entries being written to the device. */
  private readonly writes = new Set<Promise<unknown>>();
  /** Sign-out has begun: no new entry is accepted until it is cancelled. */
  private signingOut = false;
  /** This engine's own sign-out mark and the release of its lock. */
  private signOut: { token: string; release: () => void } | null = null;
  /** beginSignOut and cancelSignOut run one at a time, in the order they were called. */
  private signOutChain: Promise<unknown> = Promise.resolve();
  /** Version steps this device made, by row: from version → to version. */
  private readonly ownSteps = new Map<string, Map<number, number>>();
  /** A write about the entry just sent was refused by the store (another tab, sign-out). */
  private refused = false;
  private running: Promise<void> | null = null;
  private again = false;
  private cancelTimer: (() => void) | null = null;
  private readonly pauses = new Set<PauseReason>();
  private gatePause: 'needs-totp' | 'needs-sign-in' | null = null;
  /** The server refused for the session: hold until the session changes, so it does not loop. */
  private held = false;
  private readonly stateListeners = new Set<(state: SyncState) => void>();
  private readonly confirmedListeners = new Set<(change: ConfirmedChange) => void>();
  private readonly entryListeners = new Set<(table: SyncTable) => void>();

  private constructor(private readonly deps: SyncEngineDeps) {}

  /** Opens the engine on a user's outbox and loads what a previous session left there. */
  static async open(deps: SyncEngineDeps): Promise<SyncEngine> {
    const engine = new SyncEngine(deps);
    await engine.reload();
    engine.loaded = true;
    engine.emit();
    return engine;
  }

  get userId(): string {
    return this.deps.store.userId;
  }

  // ---- Public API ---------------------------------------------------------------------------

  onState(listener: (state: SyncState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state());
    return () => this.stateListeners.delete(listener);
  }

  onConfirmed(listener: (change: ConfirmedChange) => void): () => void {
    this.confirmedListeners.add(listener);
    return () => this.confirmedListeners.delete(listener);
  }

  /** Called with the table whenever an entry of that table is added, changed or removed. */
  onEntriesChanged(listener: (table: SyncTable) => void): () => void {
    this.entryListeners.add(listener);
    return () => this.entryListeners.delete(listener);
  }

  /** The entries of a table still on the device, in creation order, with their values. */
  localEntries(table: SyncTable): OutboxEntry[] {
    return this.entries.filter((e) => e.table === table).map((e) => structuredClone(e));
  }

  /** Stores a new row (with its client id). Resolves once it is on the device. */
  async enqueueInsert(
    table: SyncTable,
    row: JsonObject,
    options: Pick<EnqueueOptions, 'dependsOn'> = {},
  ): Promise<string> {
    const id = row['id'];
    if (typeof id !== 'string' || id === '') {
      throw new TypeError('row.id is required');
    }
    const dayId = DAY_CHILD_TABLES.includes(table) ? row['day_id'] : null;
    if (DAY_CHILD_TABLES.includes(table) && typeof dayId !== 'string') {
      throw new TypeError('day_id is required');
    }
    return this.add('insert', table, id, null, row, {
      dayId: typeof dayId === 'string' ? dayId : null,
      parents: referencedRows(table, row),
      dependsOn: options.dependsOn ?? [],
    });
  }

  /** Stores a change to an existing row, made on baseVersion. Resolves once it is on the device. */
  async enqueueSave(
    table: SyncTable,
    id: string,
    baseVersion: number,
    changes: JsonObject,
    options: EnqueueOptions = {},
  ): Promise<string> {
    if (Object.keys(changes).length === 0) {
      throw new TypeError('changes must not be empty');
    }
    const dayId = this.dayIdFor(table, options);
    return this.add('save', table, id, this.checkBase(baseVersion), changes, {
      dayId,
      parents: this.withDay(referencedRows(table, changes), dayId),
      dependsOn: options.dependsOn ?? [],
    });
  }

  /** Stores a delete of a row as it was at baseVersion. Resolves once it is on the device. */
  async enqueueDelete(
    table: SyncTable,
    id: string,
    baseVersion: number,
    options: EnqueueOptions = {},
  ): Promise<string> {
    const dayId = this.dayIdFor(table, options);
    return this.add('delete', table, id, this.checkBase(baseVersion), null, {
      dayId,
      parents: this.withDay([], dayId),
      dependsOn: options.dependsOn ?? [],
    });
  }

  state(): SyncState {
    const live = this.entries;
    const pending = live.filter((e) => e.state === 'pending').length;
    const failed = live.filter((e) => e.state === 'failed').length;
    const conflicts = live.filter((e) => e.state === 'conflict').length;
    const paused: PauseReason[] = [...this.pauses];
    if (this.gatePause) {
      paused.push(this.gatePause);
    }
    return {
      pending,
      failed,
      conflicts,
      paused,
      oldestPendingAt: live.length ? Math.min(...live.map((e) => e.createdAt)) : null,
      loaded: this.loaded,
      complete: this.loaded && this.writes.size === 0 && live.length === 0,
    };
  }

  conflicts(): SyncConflict[] {
    return this.entries
      .filter((e) => e.state === 'conflict' && e.conflict)
      .map((e) => ({
        opId: e.opId,
        table: e.table,
        kind: e.kind,
        rowId: e.rowId,
        type: e.conflict?.type ?? 'changed',
        rev: e.rev,
        local: e.payload,
        server: e.conflict?.serverRow ?? null,
      }));
  }

  /** What is still on the device only, without values (sign-out screen, P7). */
  pendingSummary(): PendingSummaryItem[] {
    return this.entries.map((e) => ({
      opId: e.opId,
      table: e.table,
      rowId: e.rowId,
      kind: e.kind,
      createdAt: e.createdAt,
      state: e.state,
      rev: e.rev,
      lastError: e.lastError,
    }));
  }

  /**
   * Her choice in a "changed" conflict: send her change again on top of the server version.
   * rev is the one of the conflict she was shown (SyncConflict.rev).
   */
  async resolveKeepMine(opId: string, rev: number): Promise<void> {
    const entry = await this.choiceEntry(opId, rev);
    const serverVersion = versionOf(entry.conflict?.serverRow ?? null);
    if (entry.conflict?.type !== 'changed' || entry.kind === 'insert' || serverVersion === null) {
      throw new SyncError('cannot-keep-mine');
    }
    const stored = await this.update(entry, {
      baseVersion: serverVersion,
      state: 'pending',
      attempts: 0,
      nextAttemptAt: this.deps.now(),
      lastError: null,
      conflict: null,
    });
    if (!stored) {
      throw new SyncError('not-a-conflict');
    }
    void this.flush();
  }

  /**
   * Her choice to keep the server version: her change is dropped. For a duplicate (another
   * device created the same day or slot), what this device queued on its own copy moves to the
   * server row: sections and symptoms of a duplicated day point to the server day, and changes
   * to the duplicated row become conflicts on the server row, so none is dropped without a choice.
   */
  async resolveKeepServer(opId: string, rev: number): Promise<void> {
    const entry = await this.choiceEntry(opId, rev);
    // Her change is dropped for the server version she saw. The server may have moved on since
    // (another device saved, deleted or created the row): that version is read again first,
    // and if it is not the one she saw, nothing is dropped and she is shown the new one.
    await this.checkServerRow(entry);
    await this.refuseWhileSigningOut();
    const server = entry.conflict?.serverRow ?? null;
    const serverId = server?.['id'];
    // Every move and the removal are one write: all of it is stored, or none of it.
    const writes: OutboxWrite[] = [];
    if (entry.conflict?.type === 'duplicate' && typeof serverId === 'string') {
      for (const other of this.entries) {
        if (other.opId === entry.opId) {
          continue;
        }
        if (other.parents.some((p) => p.table === entry.table && p.id === entry.rowId)) {
          // It points to her copy: it moves to the server row, values and all.
          const moved = (id: string) => (id === entry.rowId ? serverId : id);
          let payload = other.payload;
          if (payload) {
            payload = { ...payload };
            for (const { column, table } of REFERENCES[other.table] ?? []) {
              const value = payload[column];
              if (table === entry.table && typeof value === 'string') {
                payload[column] = moved(value);
              }
            }
          }
          writes.push(
            this.replaceWrite(other, {
              payload,
              dayId: other.dayId && entry.table === 'diary_day' ? moved(other.dayId) : other.dayId,
              parents: other.parents.map((p) =>
                p.table === entry.table ? { table: p.table, id: moved(p.id) } : p,
              ),
            }),
          );
        } else if (other.rowId === entry.rowId && other.table === entry.table) {
          writes.push(
            this.replaceWrite(other, {
              rowId: serverId,
              state: 'conflict',
              conflict: { type: 'changed', serverRow: server, detectedAt: this.deps.now() },
            }),
          );
        }
      }
    }
    writes.push({ op: 'remove', opId: entry.opId, expectedRev: entry.rev });
    const stored = await this.deps.store.commit(writes);
    await this.reload();
    this.emit();
    this.entryChanged(entry.table);
    if (!stored) {
      // Another tab changed one of these entries first: nothing was changed here.
      throw new SyncError('not-a-conflict');
    }
    void this.flush();
  }

  /** Sends a failed entry again, from the first attempt. */
  /**
   * Drops a change the server refused for good, at her request. Refused if it changed since
   * she saw it (rev), if it is no longer failed, while signing out, or if other changes depend
   * on it: nothing is dropped behind her back, so she discards those first.
   */
  async discardFailed(opId: string, rev: number): Promise<void> {
    await this.refuseWhileSigningOut();
    await this.reload();
    const entry = this.entries.find((e) => e.opId === opId);
    if (!entry) {
      throw new SyncError('not-found');
    }
    if (entry.rev !== rev) {
      throw new SyncError('conflict-changed');
    }
    if (entry.state !== 'failed') {
      throw new SyncError('not-failed');
    }
    if (this.entries.some((other) => other.opId !== opId && dependsOnEntry(other, entry))) {
      throw new SyncError('has-dependents');
    }
    if (!(await this.remove(entry))) {
      throw new SyncError('conflict-changed');
    }
  }

  async retryFailed(opId: string): Promise<void> {
    await this.refuseWhileSigningOut();
    await this.reload();
    const entry = this.entries.find((e) => e.opId === opId);
    if (!entry) {
      throw new SyncError('not-found');
    }
    if (entry.state === 'failed') {
      await this.update(entry, {
        state: 'pending',
        attempts: 0,
        missingDayAttempts: 0,
        // refreshedAt stays: a manual retry is no reason to refresh the session again early.
        nextAttemptAt: this.deps.now(),
        lastError: null,
      });
    }
    void this.flush();
  }

  /** Lock or sign-out: nothing is sent until resume. Nothing is deleted. */
  pause(reason: 'locked' | 'signing-out'): void {
    this.pauses.add(reason);
    this.emit();
  }

  resume(reason: 'locked' | 'signing-out'): void {
    this.pauses.delete(reason);
    if (reason === 'signing-out') {
      this.signingOut = false;
    }
    this.emit();
    void this.flush();
  }

  /**
   * First step of signing out (P7). Stops sending and refuses new changes, waits for what was
   * already being stored or sent, then reads the outbox again from the device. The list it
   * returns is final until cancelSignOut(): nothing can be added or confirmed meanwhile.
   */
  beginSignOut(): Promise<PendingSummaryItem[]> {
    return this.oneAtATime(() => this.startSignOut());
  }

  private async startSignOut(): Promise<PendingSummaryItem[]> {
    if (this.closed) {
      throw new SyncError('closed');
    }
    this.signingOut = true;
    this.pause('signing-out');
    // Shared by every tab: from here no tab can add, confirm or resolve an entry. The lock is
    // taken before the mark is stored, so a mark without a held lock is always a leftover.
    // Without Web Locks there is no shared mark: a mark nobody can prove alive would block
    // every tab after a reload, so only this tab stops.
    const hold = this.deps.signOutHold;
    if (!this.signOut && hold) {
      const token = this.deps.newId();
      let release: (() => void) | null = null;
      try {
        release = await hold.hold(token);
        await this.deps.store.addSigningOut(token);
        if (this.closed) {
          // The engine closed meanwhile (signed out or another user): leave nothing behind.
          await this.deps.store.removeSigningOut([token]);
          throw new SyncError('closed');
        }
      } catch (error) {
        // Nothing is half done: sign-out did not start, and she can try again.
        release?.();
        this.resume('signing-out');
        throw error;
      }
      this.signOut = { token, release };
    }
    while (this.running || this.writes.size > 0) {
      await Promise.allSettled([this.running, ...this.writes]);
    }
    // Wait for a send another tab may have under way, then read what is left.
    await this.deps.sendLock?.(async () => undefined, true);
    await this.reload();
    this.loaded = true;
    this.emit();
    return this.pendingSummary();
  }

  /** She chose not to sign out: changes are accepted and sent again, in every tab. */
  cancelSignOut(): Promise<void> {
    return this.oneAtATime(async () => {
      const own = this.signOut;
      if (own) {
        // Only this sign-out's mark: another tab that is signing out keeps its own.
        await this.deps.store.removeSigningOut([own.token]);
        own.release();
        this.signOut = null;
      }
      this.resume('signing-out');
    });
  }

  /**
   * Last step of signing out (P7), after beginSignOut in this tab and her explicit choice.
   * With discard, every change still on this device is deleted, in one transaction that
   * checks this sign-out's mark is still there; without it, they stay for her next sign-in.
   * The mark stays until the engine closes, so no tab adds anything before she is signed out.
   */
  finishSignOut(options: { readonly discard: boolean }): Promise<void> {
    return this.oneAtATime(async () => {
      if (!this.signingOut || (this.deps.signOutHold && !this.signOut)) {
        throw new SyncError('not-signing-out');
      }
      if (!options.discard) {
        return;
      }
      if (!(await this.deps.store.clearForSignOut(this.signOut?.token ?? null))) {
        throw new SyncError('not-signing-out');
      }
      // The store is empty now: nothing is read again, so a failed read cannot make a
      // confirmed deletion look like one that did not happen.
      const tables = new Set(this.entries.map((e) => e.table));
      this.entries = [];
      this.emit();
      for (const table of tables) {
        this.entryChanged(table);
      }
    });
  }

  private oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.signOutChain.then(fn, fn);
    this.signOutChain = run.catch(() => undefined);
    return run;
  }

  /** The session changed (new TOTP, sign-in, refresh): try again what the server refused. */
  sessionChanged(): void {
    this.held = false;
    void this.flush();
  }

  /** The network is back: retry now what was waiting for it. */
  kick(): void {
    const now = this.deps.now();
    // Only the time of the next try changes, in memory: nothing is written.
    this.entries = this.entries.map((e) =>
      e.state === 'pending' && e.nextAttemptAt > now ? { ...e, nextAttemptAt: now } : e,
    );
    void this.flush();
  }

  /** Sends what can be sent. Resolves when nothing more can be sent now. */
  flush(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        const work = async () => {
          do {
            this.again = false;
            await this.drain();
          } while (this.again && !this.closed);
        };
        const lock = this.deps.sendLock;
        if (lock && !(await lock(work, false))) {
          // Another tab of this user is sending this outbox: try again in a moment.
          this.schedule(LOCK_RETRY_MS);
        } else if (!lock) {
          await work();
        }
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  close(): void {
    this.closed = true;
    this.cancelTimer?.();
    this.cancelTimer = null;
    // Signed out (or the user changed): the mark is removed now if it can be, and its lock is
    // released, so any tab that still finds it removes it.
    const own = this.signOut;
    this.signOut = null;
    if (own) {
      void this.deps.store.removeSigningOut([own.token]).catch(() => undefined);
      own.release();
    }
    this.deps.store.close();
  }

  // ---- Sending ------------------------------------------------------------------------------

  private async drain(): Promise<void> {
    while (!this.closed && this.pauses.size === 0 && !this.held) {
      await this.reload();
      const now = this.deps.now();
      let next: OutboxEntry | null = null;
      let wakeAt = Number.POSITIVE_INFINITY;
      for (let i = 0; i < this.entries.length; i++) {
        const entry = this.entries[i];
        if (entry.state !== 'pending' || this.isBlocked(entry, i)) {
          continue;
        }
        if (entry.nextAttemptAt > now) {
          wakeAt = Math.min(wakeAt, entry.nextAttemptAt);
          continue;
        }
        next = entry;
        break;
      }
      if (!next) {
        this.schedule(wakeAt - now);
        this.emit();
        return;
      }
      const gate = await this.deps.gate.check();
      if (gate !== 'ready') {
        this.setGatePause(gate);
        return;
      }
      this.setGatePause(null);
      // A pause (sign-out, lock) or a new user may have come while the gate was checked.
      if (!this.canSend()) {
        break;
      }
      if (await this.otherSignOut()) {
        // Another tab is signing out: wait until it signs out or she cancels.
        this.schedule(LOCK_RETRY_MS);
        return;
      }
      this.refused = false;
      await this.send(next);
      if (this.refused) {
        // What the store holds changed under this send: read it again later, not in a loop.
        this.again = false;
        this.schedule(LOCK_RETRY_MS);
        this.emit();
        return;
      }
    }
    this.emit();
  }

  /** Nothing is paused and the session is still the one of this outbox's owner. */
  private canSend(): boolean {
    if (this.closed || this.pauses.size > 0 || this.held) {
      return false;
    }
    const current = this.deps.currentUserId?.();
    if (current !== undefined && current !== this.userId) {
      this.hold('needs-sign-in');
      return false;
    }
    return true;
  }

  /**
   * What goes first: an earlier entry for the same row; an earlier entry for a row this one
   * points to (a prescription before its planned dates, a day before its sections); for a
   * delete, earlier entries for rows that point to this one, which the delete would take with
   * it; and every entry named in dependsOn, wherever it is. An entry that waits stays pending,
   * even when what it waits for has failed or is in conflict.
   */
  private isBlocked(entry: OutboxEntry, index: number): boolean {
    if (
      entry.dependsOn.length > 0 &&
      this.entries.some((e) => e.opId !== entry.opId && entry.dependsOn.includes(e.opId))
    ) {
      return true;
    }
    for (let i = 0; i < index; i++) {
      const earlier = this.entries[i];
      if (earlier.rowId === entry.rowId && earlier.table === entry.table) {
        return true;
      }
      if (entry.parents.some((p) => p.table === earlier.table && p.id === earlier.rowId)) {
        return true;
      }
      if (
        entry.kind === 'delete' &&
        earlier.parents.some((p) => p.table === entry.table && p.id === entry.rowId)
      ) {
        return true;
      }
    }
    return false;
  }

  private async send(entry: OutboxEntry): Promise<void> {
    const { transport } = this.deps;
    if (entry.kind === 'insert') {
      await this.sendInsert(entry);
      return;
    }
    const current = await this.withOwnSteps(entry);
    if (!current) {
      return;
    }
    entry = current;
    const base = entry.baseVersion ?? 1;
    const result =
      entry.kind === 'save'
        ? await transport.save(entry.table, entry.rowId, base, entry.opId, entry.payload ?? {})
        : await transport.remove(entry.table, entry.rowId, base, entry.opId);
    if (result.ok) {
      await this.onResponse(entry, result.value);
    } else {
      await this.onError(entry, result.error);
    }
  }

  /**
   * A direct insert. For a section or symptom the day is read before and after: only when it
   * moved by exactly one version did this insert alone change it, and only then are the
   * changes queued on the day moved to the new version.
   */
  private async sendInsert(entry: OutboxEntry): Promise<void> {
    const { transport } = this.deps;
    let dayBefore: number | null = null;
    if (entry.dayId) {
      const day = await transport.readById('diary_day', entry.dayId);
      if (!day.ok) {
        await this.onError(entry, day.error, 'read');
        return;
      }
      dayBefore = versionOf(day.value);
      if (!this.canSend()) {
        return;
      }
    }
    const result = await transport.insert(entry.table, entry.payload ?? {});
    if (!result.ok) {
      await this.onError(entry, result.error);
      return;
    }
    let row = result.value;
    if (!row) {
      // Stored, but the answer has no row: read it before saying so.
      const read = await transport.readById(entry.table, entry.rowId);
      if (!read.ok) {
        await this.onError(entry, read.error, 'read');
        return;
      }
      row = read.value;
    }
    if (!row || !holdsInsert(entry.payload, row)) {
      await this.toConflict(entry, 'changed', row);
      return;
    }
    await this.confirmInsert(entry, row, dayBefore);
  }

  private async onResponse(entry: OutboxEntry, response: WriteResponse): Promise<void> {
    switch (response.status) {
      case 'saved':
      case 'deleted':
        // This call made the change: the versions in the answer are its own.
        await this.confirm(entry, response.status === 'saved' ? response.row : null, {
          row: true,
          parent: response.parent,
        });
        return;
      case 'applied': {
        // A retry of a change already made. The row is how it is now, possibly changed since by
        // another device, so its version says who changed it only if it is exactly one ahead.
        const version = versionOf(response.row);
        const own = version !== null && version === (entry.baseVersion ?? 0) + 1;
        await this.confirm(entry, response.row, { row: own, parent: null });
        return;
      }
      case 'conflict':
        await this.toConflict(entry, 'changed', response.row);
        return;
      case 'gone':
      case 'not_found': {
        // Before the server refused sessions without a recent TOTP (42501), a hidden row looked
        // the same as a deleted one. Check the session before trusting the answer.
        const gate = await this.deps.gate.check();
        if (gate !== 'ready') {
          this.hold(gate);
          return;
        }
        if (response.status === 'gone') {
          await this.confirm(entry, null, { row: false, parent: null });
        } else {
          await this.toConflict(entry, 'deleted', null);
        }
        return;
      }
    }
  }

  /**
   * A failed request: the write itself, or a read made to understand its answer (kind 'read').
   * Both go through the same rules, so a 401 or 42501 on a read pauses like on a write.
   */
  private async onError(
    entry: OutboxEntry,
    error: TransportError,
    request: 'write' | 'read' = 'write',
  ): Promise<void> {
    const action = classifyError(error, request === 'read' ? 'save' : entry.kind, entry.table);
    const code = error.code ?? String(error.httpStatus);
    switch (action.kind) {
      case 'retry':
        await this.backoff(entry, code);
        return;
      case 'retry-limited': {
        // Counted apart from network failures, so those do not use up the tries for the day.
        const missingDayAttempts = entry.missingDayAttempts + 1;
        if (missingDayAttempts >= MISSING_DAY_ATTEMPTS) {
          await this.update(entry, {
            state: 'failed',
            attempts: entry.attempts + 1,
            missingDayAttempts,
            lastError: code,
          });
        } else {
          await this.backoff(entry, code, { missingDayAttempts });
        }
        return;
      }
      case 'pause-sign-in':
        await this.update(entry, { lastError: code });
        this.hold('needs-sign-in');
        return;
      case 'refresh': {
        const now = this.deps.now();
        if (entry.refreshedAt !== null && now - entry.refreshedAt < REFRESH_WINDOW_MS) {
          // Refreshed for this entry already (here or in another tab) and still refused.
          this.hold('needs-sign-in');
          return;
        }
        // Stored first, so another tab or a reload does not refresh again for it.
        if (!(await this.update(entry, { refreshedAt: now }))) {
          return;
        }
        const gate = await this.deps.gate.refresh();
        if (gate !== 'ready') {
          this.hold(gate);
        }
        return;
      }
      case 'pause-totp': {
        await this.update(entry, { lastError: code });
        const gate = await this.deps.gate.check();
        this.hold(gate === 'needs-sign-in' ? 'needs-sign-in' : 'needs-totp');
        return;
      }
      case 'unique':
        await this.onUnique(entry, error);
        return;
      case 'fail':
        await this.update(entry, { state: 'failed', lastError: action.code });
        return;
    }
  }

  /** 23505 on an insert: a retry of this insert, a deleted id, or a duplicate from another device. */
  private async onUnique(entry: OutboxEntry, error: TransportError): Promise<void> {
    const { transport } = this.deps;
    const byId = await transport.readById(entry.table, entry.rowId);
    if (!byId.ok) {
      await this.onError(entry, byId.error, 'read');
      return;
    }
    const existing = byId.value;
    if (existing) {
      // A row with this id: confirmed only when the row as it was inserted holds what was
      // sent. The history keeps the row before every change of its data (a version bump alone
      // is not recorded), so the inserted row is the oldest entry there, or the row itself if
      // its data never changed. Otherwise it is a conflict with the server row. Nothing is
      // rebased.
      let inserted: JsonObject = existing;
      if (versionOf(existing) !== 1) {
        const history = await transport.readInsertedRow(entry.table, entry.rowId);
        if (!history.ok) {
          await this.onError(entry, history.error, 'read');
          return;
        }
        inserted = history.value ?? existing;
      }
      if (!holdsInsert(entry.payload, inserted)) {
        await this.toConflict(entry, 'changed', existing);
        return;
      }
      await this.confirmInsert(entry, existing, null);
      return;
    }
    if (isDeletedIdError(error)) {
      await this.toConflict(entry, 'deleted', null);
      return;
    }
    const key = naturalKeyOf(entry);
    let serverRow: JsonObject | null = null;
    if (key) {
      const byKey = await transport.readByKey(entry.table, key);
      if (!byKey.ok) {
        await this.onError(entry, byKey.error, 'read');
        return;
      }
      serverRow = byKey.value;
    }
    await this.toConflict(entry, 'duplicate', serverRow);
  }

  /**
   * The server confirmed a save or a delete. What this device queued on top of it is rebased
   * only from versions this very change produced: the row's when own.row, and the day's from
   * the parent of the same answer. A version read later, or one further ahead, may hold
   * another device's change, so the entries stay on their base and the server reports the
   * conflict.
   */
  private async confirm(
    entry: OutboxEntry,
    row: JsonObject | null,
    own: { readonly row: boolean; readonly parent: ParentRef | null },
  ): Promise<void> {
    if (!(await this.remove(entry))) {
      return;
    }
    const version = versionOf(row);
    if (own.row && version !== null) {
      await this.rebase(entry.table, entry.rowId, version);
    }
    if (own.parent) {
      await this.rebase('diary_day', own.parent.id, own.parent.version);
    }
    const ownStep =
      own.row &&
      entry.kind === 'save' &&
      entry.baseVersion !== null &&
      version === entry.baseVersion + 1
        ? { from: entry.baseVersion, to: version }
        : null;
    const parent = own.parent
      ? {
          id: own.parent.id,
          ownStep: { from: own.parent.version - 1, to: own.parent.version },
        }
      : null;
    this.announce(entry, row, ownStep, parent);
  }

  /**
   * The server holds the inserted row. Nothing is rebased on the row: an insert makes version
   * 1, which is what changes queued on it were made on. The day of a section or symptom is
   * rebased only when it was read just before (dayBefore) and is now exactly one ahead.
   */
  private async confirmInsert(
    entry: OutboxEntry,
    row: JsonObject,
    dayBefore: number | null,
  ): Promise<void> {
    if (!(await this.remove(entry))) {
      return;
    }
    if (entry.dayId && dayBefore !== null) {
      const day = await this.deps.transport.readById('diary_day', entry.dayId);
      if (day.ok && versionOf(day.value) === dayBefore + 1) {
        await this.rebase('diary_day', entry.dayId, dayBefore + 1);
        this.announce(entry, row, null, {
          id: entry.dayId,
          ownStep: { from: dayBefore, to: dayBefore + 1 },
        });
        return;
      }
    }
    this.announce(entry, row, null, null);
  }

  private announce(
    entry: OutboxEntry,
    row: JsonObject | null,
    ownStep: ConfirmedChange['ownStep'],
    parent: ConfirmedChange['parent'],
  ): void {
    const change: ConfirmedChange = {
      table: entry.table,
      rowId: entry.rowId,
      row,
      ownStep,
      parent,
    };
    for (const listener of this.confirmedListeners) {
      listener(change);
    }
  }

  private async rebase(table: SyncTable, rowId: string, version: number): Promise<void> {
    this.rememberOwnStep(table, rowId, version);
    for (const other of this.entries) {
      if (
        other.state === 'pending' &&
        other.table === table &&
        other.rowId === rowId &&
        other.kind !== 'insert' &&
        other.baseVersion === version - 1
      ) {
        await this.update(other, { baseVersion: version });
      }
    }
  }

  /**
   * Remembers that this device moved the row from version - 1 to version. An entry made on
   * version - 1 that was not in the list when the step was confirmed (still being stored, or
   * stored by another tab) is moved on before it is sent. Only steps of this device are kept:
   * a version reached through another device's change never moves an entry.
   */
  private rememberOwnStep(table: SyncTable, rowId: string, version: number): void {
    const key = `${table}/${rowId}`;
    const steps = this.ownSteps.get(key) ?? new Map<number, number>();
    steps.set(version - 1, version);
    // Most recent rows last; the oldest are forgotten so the map stays small.
    this.ownSteps.delete(key);
    this.ownSteps.set(key, steps);
    while (this.ownSteps.size > OWN_STEP_ROWS) {
      const oldest = this.ownSteps.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.ownSteps.delete(oldest);
    }
  }

  /**
   * The entry on the version its own steps lead to, stored before it is sent. Null when another
   * tab changed it meanwhile: it is read again and sent later.
   */
  private async withOwnSteps(entry: OutboxEntry): Promise<OutboxEntry | null> {
    const steps = this.ownSteps.get(`${entry.table}/${entry.rowId}`);
    if (!steps || entry.kind === 'insert' || entry.baseVersion === null) {
      return entry;
    }
    let base = entry.baseVersion;
    for (let next = steps.get(base); next !== undefined; next = steps.get(base)) {
      base = next;
    }
    if (base === entry.baseVersion) {
      return entry;
    }
    if (!(await this.update(entry, { baseVersion: base }))) {
      return null;
    }
    return this.entries.find((e) => e.opId === entry.opId) ?? null;
  }

  private async toConflict(
    entry: OutboxEntry,
    type: ConflictType,
    serverRow: JsonObject | null,
  ): Promise<void> {
    await this.update(entry, {
      state: 'conflict',
      lastError: null,
      conflict: { type, serverRow, detectedAt: this.deps.now() },
    });
  }

  private async backoff(
    entry: OutboxEntry,
    code: string,
    patch: Partial<OutboxEntry> = {},
  ): Promise<void> {
    const attempts = entry.attempts + 1;
    await this.update(entry, {
      ...patch,
      attempts,
      lastError: code,
      nextAttemptAt: this.deps.now() + backoffMs(attempts, this.deps.random),
    });
  }

  // ---- Storage ------------------------------------------------------------------------------

  private async add(
    kind: OpKind,
    table: SyncTable,
    rowId: string,
    baseVersion: number | null,
    payload: JsonObject | null,
    links: {
      readonly dayId: string | null;
      readonly parents: readonly RowRef[];
      readonly dependsOn: readonly string[];
    },
  ): Promise<string> {
    if (this.closed) {
      throw new SyncError('closed');
    }
    if (this.signingOut) {
      throw new SyncError('signing-out');
    }
    const now = this.deps.now();
    const write = this.addEntry({
      opId: this.deps.newId(),
      userId: this.userId,
      kind,
      table,
      rowId,
      baseVersion,
      payload,
      dayId: links.dayId,
      parents: links.parents,
      dependsOn: links.dependsOn,
      createdAt: now,
      attempts: 0,
      missingDayAttempts: 0,
      refreshedAt: null,
      nextAttemptAt: now,
      state: 'pending',
      lastError: null,
      conflict: null,
    });
    // Until it is on the device, nothing may say that everything is saved.
    this.writes.add(write);
    this.emit();
    let entry: OutboxEntry;
    try {
      entry = await write;
    } finally {
      this.writes.delete(write);
    }
    if (!this.entries.some((e) => e.opId === entry.opId)) {
      this.entries = [...this.entries, entry].sort((a, b) => a.seq - b.seq);
    }
    this.emit();
    this.entryChanged(table);
    void this.flush();
    return entry.opId;
  }

  private replaceWrite(entry: OutboxEntry, patch: Partial<OutboxEntry>): OutboxWrite {
    return { op: 'replace', entry: { ...entry, ...patch }, expectedRev: entry.rev };
  }

  /**
   * Stores a change to an entry, only if no other tab changed it since it was read. Returns
   * false when it did not: then what the store holds is read again and nothing else is done.
   */
  private async update(entry: OutboxEntry, patch: Partial<OutboxEntry>): Promise<boolean> {
    const stored = await this.deps.store.commit([this.replaceWrite(entry, patch)]);
    if (stored) {
      const next: OutboxEntry = { ...entry, ...patch, rev: entry.rev + 1 };
      this.entries = this.entries.map((e) => (e.opId === entry.opId ? next : e));
    } else {
      this.refused = true;
      await this.reload();
    }
    this.emit();
    this.entryChanged(entry.table);
    return stored;
  }

  /** Removes a confirmed entry, only if no other tab changed or removed it first. */
  private async remove(entry: OutboxEntry): Promise<boolean> {
    const stored = await this.deps.store.commit([
      { op: 'remove', opId: entry.opId, expectedRev: entry.rev },
    ]);
    if (stored) {
      this.entries = this.entries.filter((e) => e.opId !== entry.opId);
    } else {
      this.refused = true;
      await this.reload();
    }
    this.emit();
    this.entryChanged(entry.table);
    return stored;
  }

  /** The store is the source of truth: another tab may have added or confirmed entries. */
  private async reload(): Promise<void> {
    const stored = await this.deps.store.list();
    const mine = stored.filter((e) => e.userId === this.userId);
    // Keep a sooner retry time set by kick() for entries that did not change in the store.
    const local = new Map(this.entries.map((e) => [e.opId, e]));
    this.entries = mine.map((e) => {
      const known = local.get(e.opId);
      return known && known.nextAttemptAt < e.nextAttemptAt && known.rev === e.rev
        ? { ...e, nextAttemptAt: known.nextAttemptAt }
        : e;
    });
  }

  private async refuseWhileSigningOut(): Promise<void> {
    if (this.signingOut || (await this.otherSignOut())) {
      throw new SyncError('signing-out');
    }
  }

  /**
   * Whether a sign-out of another tab is under way. Marks whose lock nobody holds (a tab that
   * reloaded, closed or finished signing out) are removed here.
   */
  private async otherSignOut(): Promise<boolean> {
    const tokens = await this.deps.store.signingOutTokens();
    if (tokens.length === 0) {
      return false;
    }
    // Without Web Locks no tab stores a mark, so any mark found is left from an older version.
    const hold = this.deps.signOutHold;
    const held = new Set(hold ? await hold.held(tokens) : []);
    const stale = tokens.filter((t) => !held.has(t) && t !== this.signOut?.token);
    if (stale.length > 0) {
      await this.deps.store.removeSigningOut(stale);
    }
    return tokens.length > stale.length;
  }

  /** Stores a new entry; a leftover sign-out mark is removed and the write tried once more. */
  private async addEntry(entry: NewOutboxEntry): Promise<OutboxEntry> {
    try {
      return await this.deps.store.add(entry);
    } catch (error) {
      if (
        !(error instanceof SyncError) ||
        error.code !== 'signing-out' ||
        this.signingOut ||
        (await this.otherSignOut())
      ) {
        throw error;
      }
      return this.deps.store.add(entry);
    }
  }

  /**
   * Reads the server row of a conflict again. Throws cannot-check-server when it cannot be read
   * (no network, no session, no recent TOTP): the conflict stays as it is. Throws
   * conflict-changed when it is not the row she was shown: the conflict is stored with the row
   * as it is now, under a new rev.
   */
  private async checkServerRow(entry: OutboxEntry): Promise<void> {
    const conflict = entry.conflict;
    if (!conflict) {
      throw new SyncError('not-a-conflict');
    }
    let read: TransportResult<JsonObject | null> | null;
    if (conflict.type === 'duplicate') {
      // The row of another device found by the natural key. Without a key, none was shown.
      const key = naturalKeyOf(entry);
      read = key
        ? await this.readChecked(() => this.deps.transport.readByKey(entry.table, key))
        : null;
    } else {
      read = await this.readChecked(() => this.deps.transport.readById(entry.table, entry.rowId));
    }
    if (!read) {
      return;
    }
    if (!read.ok) {
      throw new SyncError('cannot-check-server');
    }
    const current = read.value;
    if (sameServerRow(conflict.serverRow, current)) {
      return;
    }
    const type: ConflictType =
      conflict.type === 'duplicate' ? 'duplicate' : current ? 'changed' : 'deleted';
    await this.update(entry, {
      conflict: { type, serverRow: current, detectedAt: this.deps.now() },
    });
    throw new SyncError('conflict-changed');
  }

  /** A read made only when the session can read every row: a hidden row is not a deleted one. */
  private async readChecked(
    read: () => Promise<TransportResult<JsonObject | null>>,
  ): Promise<TransportResult<JsonObject | null>> {
    if ((await this.deps.gate.check()) !== 'ready') {
      return { ok: false, error: { httpStatus: 0, code: 'gate' } };
    }
    return read();
  }

  /**
   * The conflict she answers, read again from the device. Refused if it is not the one she was
   * shown: another tab resolved it, or it became a new conflict on a newer server version.
   */
  private async choiceEntry(opId: string, rev: number): Promise<OutboxEntry> {
    await this.refuseWhileSigningOut();
    await this.reload();
    const entry = this.conflictEntry(opId);
    if (entry.rev !== rev) {
      throw new SyncError('conflict-changed');
    }
    return entry;
  }

  private conflictEntry(opId: string): OutboxEntry {
    const entry = this.entries.find((e) => e.opId === opId);
    if (!entry) {
      throw new SyncError('not-found');
    }
    if (entry.state !== 'conflict') {
      throw new SyncError('not-a-conflict');
    }
    return entry;
  }

  private checkBase(baseVersion: number): number {
    if (!Number.isInteger(baseVersion) || baseVersion < 1) {
      throw new TypeError('baseVersion must be a whole number, 1 or more');
    }
    return baseVersion;
  }

  private withDay(parents: RowRef[], dayId: string | null): RowRef[] {
    return dayId && !parents.some((p) => p.table === 'diary_day' && p.id === dayId)
      ? [...parents, { table: 'diary_day', id: dayId }]
      : parents;
  }

  private dayIdFor(table: SyncTable, options: EnqueueOptions): string | null {
    if (!DAY_CHILD_TABLES.includes(table)) {
      return null;
    }
    if (!options.dayId) {
      throw new TypeError('dayId is required for sections and symptoms');
    }
    return options.dayId;
  }

  private setGatePause(value: 'needs-totp' | 'needs-sign-in' | null): void {
    if (this.gatePause !== value) {
      this.gatePause = value;
      this.emit();
    }
  }

  private hold(reason: 'needs-totp' | 'needs-sign-in'): void {
    this.held = true;
    this.setGatePause(reason);
  }

  private schedule(ms: number): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    if (Number.isFinite(ms) && !this.closed) {
      this.cancelTimer = this.deps.setTimer(
        () => {
          this.cancelTimer = null;
          void this.flush();
        },
        Math.max(0, ms),
      );
    }
  }

  private entryChanged(table: SyncTable): void {
    for (const listener of this.entryListeners) {
      listener(table);
    }
  }

  private emit(): void {
    const state = this.state();
    for (const listener of this.stateListeners) {
      listener(state);
    }
  }
}
