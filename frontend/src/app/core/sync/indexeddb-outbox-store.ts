import { OutboxStore, OutboxStoreFactory } from './outbox-store';
import { OutboxEntry } from './sync-types';

const STORE = 'entries';

/** One database per user (7.1). The name only prevents app mistakes: it is not a security boundary (7.5). */
export function outboxDatabaseName(userId: string): string {
  return `monjuaro-outbox-${userId}`;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexeddb'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('indexeddb'));
    tx.onabort = () => reject(tx.error ?? new Error('indexeddb'));
  });
}

class IndexedDbOutboxStore implements OutboxStore {
  constructor(
    readonly userId: string,
    private readonly db: IDBDatabase,
  ) {}

  async list(): Promise<OutboxEntry[]> {
    const tx = this.db.transaction(STORE, 'readonly');
    const rows = await request(tx.objectStore(STORE).getAll() as IDBRequest<OutboxEntry[]>);
    return rows.filter((e) => e.userId === this.userId).sort((a, b) => a.seq - b.seq);
  }

  async put(entry: OutboxEntry): Promise<void> {
    if (entry.userId !== this.userId) {
      throw new Error('outbox of another user');
    }
    // strict: the transaction completes only once the data is on disk.
    const tx = this.db.transaction(STORE, 'readwrite', { durability: 'strict' });
    tx.objectStore(STORE).put(entry);
    await done(tx);
  }

  async delete(opId: string): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite', { durability: 'strict' });
    tx.objectStore(STORE).delete(opId);
    await done(tx);
  }

  close(): void {
    this.db.close();
  }
}

/** Opens the outbox of one user with the browser's IndexedDB. No library. */
export const indexedDbOutboxFactory: OutboxStoreFactory = async (userId) => {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    throw new Error('invalid user id');
  }
  const open = indexedDB.open(outboxDatabaseName(userId), 1);
  open.onupgradeneeded = () => {
    open.result.createObjectStore(STORE, { keyPath: 'opId' });
  };
  const db = await request(open);
  return new IndexedDbOutboxStore(userId, db);
};
