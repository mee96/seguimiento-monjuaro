import { OutboxEntry } from './sync-types';

/**
 * Durable storage of the outbox of one user. put and delete resolve only once the change is
 * stored, so the app can say "Saved on this device" after put resolves.
 */
export interface OutboxStore {
  readonly userId: string;
  /** Every entry, in creation order. */
  list(): Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  delete(opId: string): Promise<void>;
  close(): void;
}

/** Opens the outbox of one user. Never opens another user's. */
export type OutboxStoreFactory = (userId: string) => Promise<OutboxStore>;

/** In-memory outbox for tests. Entries of every user live in one shared map, by user. */
export class MemoryOutboxStore implements OutboxStore {
  constructor(
    readonly userId: string,
    private readonly rows: Map<string, OutboxEntry> = new Map(),
  ) {}

  async list(): Promise<OutboxEntry[]> {
    return [...this.rows.values()].sort((a, b) => a.seq - b.seq).map((e) => structuredClone(e));
  }

  async put(entry: OutboxEntry): Promise<void> {
    this.rows.set(entry.opId, structuredClone(entry));
  }

  async delete(opId: string): Promise<void> {
    this.rows.delete(opId);
  }

  close(): void {
    // Nothing to release.
  }
}

/** A factory that keeps each user's entries between openings, like IndexedDB across reloads. */
export function memoryOutboxFactory(): {
  factory: OutboxStoreFactory;
  opened: string[];
  data: Map<string, Map<string, OutboxEntry>>;
} {
  const data = new Map<string, Map<string, OutboxEntry>>();
  const opened: string[] = [];
  const factory: OutboxStoreFactory = async (userId) => {
    opened.push(userId);
    let rows = data.get(userId);
    if (!rows) {
      rows = new Map();
      data.set(userId, rows);
    }
    return new MemoryOutboxStore(userId, rows);
  };
  return { factory, opened, data };
}
