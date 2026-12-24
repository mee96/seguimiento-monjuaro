import { OutboxEntry, SyncError } from './sync-types';

/** A new entry, before the store gives it its place in the queue and its first revision. */
export type NewOutboxEntry = Omit<OutboxEntry, 'seq' | 'rev'>;

/** One step of an atomic write. expectedRev is the revision the caller last read. */
export type OutboxWrite =
  | { readonly op: 'replace'; readonly entry: OutboxEntry; readonly expectedRev: number }
  | { readonly op: 'remove'; readonly opId: string; readonly expectedRev: number };

/**
 * Durable storage of the outbox of one user, shared by every tab of that user. Every method
 * resolves only once the change is stored, so the app can say "Saved on this device".
 *
 * Writes are conditional: commit applies all its steps or none, and only if every entry is
 * still stored with the revision the caller read. A tab that answers late therefore cannot
 * bring back an entry another tab confirmed, nor undo a choice she made in another tab.
 *
 * While sign-out is under way (a flag shared by every tab), add throws SyncError('signing-out')
 * and commit changes nothing, so the list shown on the sign-out screen stays as it was read.
 */
export interface OutboxStore {
  readonly userId: string;
  /** Every entry, in queue order. */
  list(): Promise<OutboxEntry[]>;
  /** Stores a new entry with the next place in the queue, shared by every tab. */
  add(entry: NewOutboxEntry): Promise<OutboxEntry>;
  /**
   * true when every step was applied; false when nothing was, because an entry had changed or
   * sign-out is under way.
   */
  commit(writes: readonly OutboxWrite[]): Promise<boolean>;
  setSigningOut(on: boolean): Promise<void>;
  isSigningOut(): Promise<boolean>;
  close(): void;
}

/** Opens the outbox of one user. Never opens another user's. */
export type OutboxStoreFactory = (userId: string) => Promise<OutboxStore>;

/** What two tabs of the same user share in memory: the entries and the queue counter. */
export interface MemoryOutboxData {
  readonly rows: Map<string, OutboxEntry>;
  seq: number;
  signingOut?: boolean;
}

/** In-memory outbox for tests. Two stores opened on the same data behave like two tabs. */
export class MemoryOutboxStore implements OutboxStore {
  constructor(
    readonly userId: string,
    private readonly data: MemoryOutboxData = { rows: new Map(), seq: 0 },
  ) {}

  async list(): Promise<OutboxEntry[]> {
    return [...this.data.rows.values()]
      .sort((a, b) => a.seq - b.seq)
      .map((e) => structuredClone(e));
  }

  async add(entry: NewOutboxEntry): Promise<OutboxEntry> {
    if (this.data.signingOut) {
      throw new SyncError('signing-out');
    }
    this.data.seq += 1;
    const stored: OutboxEntry = { ...entry, seq: this.data.seq, rev: 1 };
    this.data.rows.set(stored.opId, structuredClone(stored));
    return structuredClone(stored);
  }

  async commit(writes: readonly OutboxWrite[]): Promise<boolean> {
    const rows = this.data.rows;
    if (this.data.signingOut) {
      return false;
    }
    for (const w of writes) {
      const opId = w.op === 'replace' ? w.entry.opId : w.opId;
      if (rows.get(opId)?.rev !== w.expectedRev) {
        return false;
      }
    }
    for (const w of writes) {
      if (w.op === 'replace') {
        rows.set(w.entry.opId, structuredClone({ ...w.entry, rev: w.expectedRev + 1 }));
      } else {
        rows.delete(w.opId);
      }
    }
    return true;
  }

  async setSigningOut(on: boolean): Promise<void> {
    this.data.signingOut = on;
  }

  async isSigningOut(): Promise<boolean> {
    return this.data.signingOut === true;
  }

  close(): void {
    // Nothing to release.
  }
}

/** A factory that keeps each user's entries between openings, like IndexedDB across reloads. */
export function memoryOutboxFactory(): {
  factory: OutboxStoreFactory;
  opened: string[];
  data: Map<string, MemoryOutboxData>;
} {
  const data = new Map<string, MemoryOutboxData>();
  const opened: string[] = [];
  const factory: OutboxStoreFactory = async (userId) => {
    opened.push(userId);
    let shared = data.get(userId);
    if (!shared) {
      shared = { rows: new Map(), seq: 0 };
      data.set(userId, shared);
    }
    return new MemoryOutboxStore(userId, shared);
  };
  return { factory, opened, data };
}
