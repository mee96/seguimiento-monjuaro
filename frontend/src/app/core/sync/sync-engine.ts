import { backoffMs, classifyError, isDeletedIdError, MISSING_DAY_ATTEMPTS } from './classify';
import { OutboxStore } from './outbox-store';
import { ParentRef, SyncTransport, TransportError, WriteResponse } from './sync-transport';
import {
  ConfirmedChange,
  ConflictType,
  DAY_CHILD_TABLES,
  JsonObject,
  NATURAL_KEYS,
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
}

export interface ChildOptions {
  /** Required for diary_section and diary_symptom. */
  readonly dayId?: string;
}

function versionOf(row: JsonObject | null): number | null {
  const v = row?.['version'];
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

/**
 * The outbox and its sender (7.1 to 7.3). One per signed-in user. Every change is stored
 * before it is sent, sent one at a time in creation order, and removed only when the server
 * confirms it or she discards it. Nothing is overwritten: a stale change becomes a conflict.
 */
export class SyncEngine {
  private entries: OutboxEntry[] = [];
  private seq = 0;
  private closed = false;
  private running: Promise<void> | null = null;
  private again = false;
  private cancelTimer: (() => void) | null = null;
  private readonly pauses = new Set<PauseReason>();
  private gatePause: 'needs-totp' | 'needs-sign-in' | null = null;
  /** The server refused for the session: hold until the session changes, so it does not loop. */
  private held = false;
  private readonly refreshed = new Set<string>();
  private readonly stateListeners = new Set<(state: SyncState) => void>();
  private readonly confirmedListeners = new Set<(change: ConfirmedChange) => void>();
  private readonly entryListeners = new Set<(table: SyncTable) => void>();

  private constructor(private readonly deps: SyncEngineDeps) {}

  /** Opens the engine on a user's outbox and loads what a previous session left there. */
  static async open(deps: SyncEngineDeps): Promise<SyncEngine> {
    const engine = new SyncEngine(deps);
    await engine.reload();
    engine.seq = engine.entries.reduce((max, e) => Math.max(max, e.seq), 0);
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
  async enqueueInsert(table: SyncTable, row: JsonObject): Promise<string> {
    const id = row['id'];
    if (typeof id !== 'string' || id === '') {
      throw new TypeError('row.id is required');
    }
    const dayId = DAY_CHILD_TABLES.includes(table) ? row['day_id'] : null;
    if (DAY_CHILD_TABLES.includes(table) && typeof dayId !== 'string') {
      throw new TypeError('day_id is required');
    }
    return this.add('insert', table, id, null, row, typeof dayId === 'string' ? dayId : null);
  }

  /** Stores a change to an existing row, made on baseVersion. Resolves once it is on the device. */
  async enqueueSave(
    table: SyncTable,
    id: string,
    baseVersion: number,
    changes: JsonObject,
    options: ChildOptions = {},
  ): Promise<string> {
    if (Object.keys(changes).length === 0) {
      throw new TypeError('changes must not be empty');
    }
    return this.add(
      'save',
      table,
      id,
      this.checkBase(baseVersion),
      changes,
      this.dayIdFor(table, options),
    );
  }

  /** Stores a delete of a row as it was at baseVersion. Resolves once it is on the device. */
  async enqueueDelete(
    table: SyncTable,
    id: string,
    baseVersion: number,
    options: ChildOptions = {},
  ): Promise<string> {
    return this.add(
      'delete',
      table,
      id,
      this.checkBase(baseVersion),
      null,
      this.dayIdFor(table, options),
    );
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
      complete: live.length === 0,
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
        local: e.payload,
        server: e.conflict?.serverRow ?? null,
      }));
  }

  /** What is still on the device only, without values (sign-out screen, P7). */
  pendingSummary(): PendingSummaryItem[] {
    return this.entries.map((e) => ({
      opId: e.opId,
      table: e.table,
      kind: e.kind,
      createdAt: e.createdAt,
      state: e.state,
    }));
  }

  /** Her choice in a "changed" conflict: send her change again on top of the server version. */
  async resolveKeepMine(opId: string): Promise<void> {
    const entry = this.conflictEntry(opId);
    const serverVersion = versionOf(entry.conflict?.serverRow ?? null);
    if (entry.conflict?.type !== 'changed' || entry.kind === 'insert' || serverVersion === null) {
      throw new SyncError('cannot-keep-mine');
    }
    await this.update(entry, {
      baseVersion: serverVersion,
      state: 'pending',
      attempts: 0,
      nextAttemptAt: this.deps.now(),
      lastError: null,
      conflict: null,
    });
    void this.flush();
  }

  /**
   * Her choice to keep the server version: her change is dropped. For a duplicate (another
   * device created the same day or slot), what this device queued on its own copy moves to the
   * server row: sections and symptoms of a duplicated day point to the server day, and changes
   * to the duplicated row become conflicts on the server row, so none is dropped without a choice.
   */
  async resolveKeepServer(opId: string): Promise<void> {
    const entry = this.conflictEntry(opId);
    const server = entry.conflict?.serverRow ?? null;
    const serverId = server?.['id'];
    if (entry.conflict?.type === 'duplicate' && typeof serverId === 'string') {
      for (const other of this.entries) {
        if (other.opId === entry.opId) {
          continue;
        }
        if (other.dayId === entry.rowId && entry.table === 'diary_day') {
          const payload =
            other.kind === 'insert' && other.payload
              ? { ...other.payload, day_id: serverId }
              : other.payload;
          await this.update(other, { dayId: serverId, payload });
        } else if (other.rowId === entry.rowId && other.table === entry.table) {
          await this.update(other, {
            rowId: serverId,
            state: 'conflict',
            conflict: { type: 'changed', serverRow: server, detectedAt: this.deps.now() },
          });
        }
      }
    }
    await this.remove(entry);
    void this.flush();
  }

  /** Sends a failed entry again, from the first attempt. */
  async retryFailed(opId: string): Promise<void> {
    const entry = this.entries.find((e) => e.opId === opId);
    if (!entry) {
      throw new SyncError('not-found');
    }
    if (entry.state === 'failed') {
      await this.update(entry, {
        state: 'pending',
        attempts: 0,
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
    this.emit();
    void this.flush();
  }

  /** The session changed (new TOTP, sign-in, refresh): try again what the server refused. */
  sessionChanged(): void {
    this.held = false;
    void this.flush();
  }

  /** The network is back: retry now what was waiting for it. */
  kick(): void {
    const now = this.deps.now();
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
        do {
          this.again = false;
          await this.drain();
        } while (this.again && !this.closed);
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
      await this.send(next);
    }
    this.emit();
  }

  /** An earlier entry for the same row, or for the day of a section or symptom, goes first. */
  private isBlocked(entry: OutboxEntry, index: number): boolean {
    for (let i = 0; i < index; i++) {
      const earlier = this.entries[i];
      if (earlier.rowId === entry.rowId && earlier.table === entry.table) {
        return true;
      }
      if (entry.dayId && earlier.table === 'diary_day' && earlier.rowId === entry.dayId) {
        return true;
      }
    }
    return false;
  }

  private async send(entry: OutboxEntry): Promise<void> {
    const { transport } = this.deps;
    if (entry.kind === 'insert') {
      const result = await transport.insert(entry.table, entry.payload ?? {});
      if (result.ok) {
        await this.confirm(entry, result.value, null);
      } else {
        await this.onError(entry, result.error);
      }
      return;
    }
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

  private async onResponse(entry: OutboxEntry, response: WriteResponse): Promise<void> {
    switch (response.status) {
      case 'saved':
      case 'applied':
        await this.confirm(entry, response.row, response.parent);
        return;
      case 'deleted':
      case 'gone':
        await this.confirm(entry, null, response.parent);
        return;
      case 'conflict':
        await this.toConflict(entry, 'changed', response.row);
        return;
      case 'not_found': {
        // The server cannot tell a deleted row from one hidden by an old TOTP: check first.
        const gate = await this.deps.gate.check();
        if (gate !== 'ready') {
          this.hold(gate);
          return;
        }
        await this.toConflict(entry, 'deleted', null);
        return;
      }
    }
  }

  private async onError(entry: OutboxEntry, error: TransportError): Promise<void> {
    const action = classifyError(error, entry.kind, entry.table);
    const code = error.code ?? String(error.httpStatus);
    switch (action.kind) {
      case 'retry':
        await this.backoff(entry, code);
        return;
      case 'retry-limited':
        if (entry.attempts + 1 >= MISSING_DAY_ATTEMPTS) {
          await this.update(entry, {
            state: 'failed',
            attempts: entry.attempts + 1,
            lastError: code,
          });
        } else {
          await this.backoff(entry, code);
        }
        return;
      case 'refresh': {
        const firstTime = !this.refreshed.has(entry.opId);
        this.refreshed.add(entry.opId);
        const gate = await this.deps.gate.refresh();
        if (gate === 'ready' && firstTime) {
          return;
        }
        this.hold(gate === 'ready' ? 'needs-sign-in' : gate);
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
      await this.backoff(entry, byId.error.code ?? String(byId.error.httpStatus));
      return;
    }
    if (byId.value) {
      // The first attempt was applied and its answer was lost.
      await this.confirm(entry, byId.value, null);
      return;
    }
    if (isDeletedIdError(error)) {
      await this.toConflict(entry, 'deleted', null);
      return;
    }
    const columns = NATURAL_KEYS[entry.table];
    let serverRow: JsonObject | null = null;
    if (columns && entry.payload) {
      const key: JsonObject = {};
      for (const column of columns) {
        key[column] = entry.payload[column] ?? null;
      }
      const byKey = await transport.readByKey(entry.table, key);
      if (!byKey.ok) {
        await this.backoff(entry, byKey.error.code ?? String(byKey.error.httpStatus));
        return;
      }
      serverRow = byKey.value;
    }
    await this.toConflict(entry, 'duplicate', serverRow);
  }

  /**
   * The server confirmed the entry. What this device queued on top of it is rebased: an entry
   * for the same row, or for its day, whose base is exactly one version behind gets the new
   * version. An entry further behind is left alone: another device changed the row.
   */
  private async confirm(
    entry: OutboxEntry,
    row: JsonObject | null,
    parent: ParentRef | null,
  ): Promise<void> {
    await this.remove(entry);
    const version = versionOf(row);
    if (version !== null) {
      await this.rebase(entry.table, entry.rowId, version);
    }
    let dayVersion = parent?.version ?? null;
    if (dayVersion === null && entry.dayId && entry.kind === 'insert') {
      // A direct insert of a section or symptom bumps its day, but the answer does not say so.
      const day = await this.deps.transport.readById('diary_day', entry.dayId);
      dayVersion = day.ok ? versionOf(day.value) : null;
    }
    const dayId = parent?.id ?? entry.dayId;
    if (dayVersion !== null && dayId) {
      await this.rebase('diary_day', dayId, dayVersion);
    }
    const change: ConfirmedChange = { table: entry.table, rowId: entry.rowId, row };
    for (const listener of this.confirmedListeners) {
      listener(change);
    }
  }

  private async rebase(table: SyncTable, rowId: string, version: number): Promise<void> {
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

  private async backoff(entry: OutboxEntry, code: string): Promise<void> {
    const attempts = entry.attempts + 1;
    await this.update(entry, {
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
    dayId: string | null,
  ): Promise<string> {
    if (this.closed) {
      throw new SyncError('closed');
    }
    const now = this.deps.now();
    this.seq += 1;
    const entry: OutboxEntry = {
      opId: this.deps.newId(),
      seq: this.seq,
      userId: this.userId,
      kind,
      table,
      rowId,
      baseVersion,
      payload,
      dayId,
      createdAt: now,
      attempts: 0,
      nextAttemptAt: now,
      state: 'pending',
      lastError: null,
      conflict: null,
    };
    await this.deps.store.put(entry);
    this.entries = [...this.entries, entry];
    this.emit();
    this.entryChanged(table);
    void this.flush();
    return entry.opId;
  }

  private async update(entry: OutboxEntry, patch: Partial<OutboxEntry>): Promise<void> {
    const next: OutboxEntry = { ...entry, ...patch };
    await this.deps.store.put(next);
    this.entries = this.entries.map((e) => (e.opId === entry.opId ? next : e));
    this.emit();
    this.entryChanged(entry.table);
  }

  private async remove(entry: OutboxEntry): Promise<void> {
    await this.deps.store.delete(entry.opId);
    this.entries = this.entries.filter((e) => e.opId !== entry.opId);
    this.refreshed.delete(entry.opId);
    this.emit();
    this.entryChanged(entry.table);
  }

  /** The store is the source of truth: another tab may have added or confirmed entries. */
  private async reload(): Promise<void> {
    const stored = await this.deps.store.list();
    const mine = stored.filter((e) => e.userId === this.userId);
    // Keep a sooner retry time set by kick() for entries that did not change in the store.
    const local = new Map(this.entries.map((e) => [e.opId, e]));
    this.entries = mine.map((e) => {
      const known = local.get(e.opId);
      return known && known.nextAttemptAt < e.nextAttemptAt && known.attempts === e.attempts
        ? { ...e, nextAttemptAt: known.nextAttemptAt }
        : e;
    });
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

  private dayIdFor(table: SyncTable, options: ChildOptions): string | null {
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
