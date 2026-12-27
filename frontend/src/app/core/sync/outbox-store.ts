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
  /**
   * Sign-out marks, shared by every tab. Each sign-out adds its own token and removes only
   * that one; adding and confirming entries are refused while any token is there.
   */
  addSigningOut(token: string): Promise<void>;
  removeSigningOut(tokens: readonly string[]): Promise<void>;
  signingOutTokens(): Promise<string[]>;
  /**
   * Deletes every entry, only while this sign-out's mark is still there (null: no mark to
   * check, where the browser has no Web Locks). false when the mark was gone.
   */
  clearForSignOut(token: string | null): Promise<boolean>;
  close(): void;
}

/** Opens the outbox of one user. Never opens another user's. */
export type OutboxStoreFactory = (userId: string) => Promise<OutboxStore>;

/** What two tabs of the same user share in memory: the entries and the queue counter. */
export interface MemoryOutboxData {
  readonly rows: Map<string, OutboxEntry>;
  seq: number;
  signingOut?: string[];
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
    if (this.data.signingOut?.length) {
      throw new SyncError('signing-out');
    }
    this.data.seq += 1;
    const stored: OutboxEntry = { ...entry, seq: this.data.seq, rev: 1 };
    this.data.rows.set(stored.opId, structuredClone(stored));
    return structuredClone(stored);
  }

  async commit(writes: readonly OutboxWrite[]): Promise<boolean> {
    const rows = this.data.rows;
    if (this.data.signingOut?.length) {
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

  async addSigningOut(token: string): Promise<void> {
    const tokens = this.data.signingOut ?? [];
    this.data.signingOut = tokens.includes(token) ? tokens : [...tokens, token];
  }

  async removeSigningOut(tokens: readonly string[]): Promise<void> {
    this.data.signingOut = (this.data.signingOut ?? []).filter((t) => !tokens.includes(t));
  }

  async clearForSignOut(token: string | null): Promise<boolean> {
    if (token !== null && !(this.data.signingOut ?? []).includes(token)) {
      return false;
    }
    this.data.rows.clear();
    return true;
  }

  async signingOutTokens(): Promise<string[]> {
    return [...(this.data.signingOut ?? [])];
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
