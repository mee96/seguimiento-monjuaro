import { NewOutboxEntry, OutboxStore, OutboxStoreFactory, OutboxWrite } from './outbox-store';
import { OutboxEntry, SyncError } from './sync-types';

const STORE = 'entries';
const META = 'meta';
const SEQ_KEY = 'seq';
const SIGNING_OUT_KEY = 'signingOut';

/**
 * The sign-out marks as stored. The first version kept a plain true, which has no holder: it
 * is read as a mark of its own, so the engine finds it held by nobody and removes it.
 */
const LEGACY_SIGN_OUT = 'legacy';

function signOutTokens(value: unknown): string[] {
  if (value === true) {
    return [LEGACY_SIGN_OUT];
  }
  return Array.isArray(value) ? value.filter((t): t is string => typeof t === 'string') : [];
}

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

/** Resolves true once the transaction is on disk, false if it was aborted on purpose. */
function done(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(true);
    // A failed request aborts the transaction with tx.error set: reported from onabort.
    tx.onabort = () => (tx.error ? reject(tx.error) : resolve(false));
  });
}

/** Entries written by version 1 of the database have no revision or day counter yet. */
function normalise(entry: OutboxEntry): OutboxEntry {
  return {
    ...entry,
    rev: entry.rev ?? 0,
    missingDayAttempts: entry.missingDayAttempts ?? 0,
    refreshedAt: entry.refreshedAt ?? null,
    parents: entry.parents ?? (entry.dayId ? [{ table: 'diary_day', id: entry.dayId }] : []),
    dependsOn: entry.dependsOn ?? [],
  };
}

class IndexedDbOutboxStore implements OutboxStore {
  constructor(
    readonly userId: string,
    private readonly db: IDBDatabase,
  ) {}

  async list(): Promise<OutboxEntry[]> {
    const tx = this.db.transaction(STORE, 'readonly');
    const rows = await request(tx.objectStore(STORE).getAll() as IDBRequest<OutboxEntry[]>);
    return rows
      .filter((e) => e.userId === this.userId)
      .map(normalise)
      .sort((a, b) => a.seq - b.seq);
  }

  /** The counter and the entry are written in one transaction, so two tabs never share a seq. */
  async add(entry: NewOutboxEntry): Promise<OutboxEntry> {
    if (entry.userId !== this.userId) {
      throw new Error('outbox of another user');
    }
    // strict: the transaction completes only once the data is on disk.
    const tx = this.db.transaction([STORE, META], 'readwrite', { durability: 'strict' });
    const entries = tx.objectStore(STORE);
    const meta = tx.objectStore(META);
    let stored: OutboxEntry | null = null;
    let refused = false;
    const write = (last: number) => {
      stored = { ...entry, seq: last + 1, rev: 1 };
      meta.put(last + 1, SEQ_KEY);
      entries.put(stored);
    };
    const flag = meta.get(SIGNING_OUT_KEY);
    flag.onsuccess = () => {
      if (signOutTokens(flag.result).length > 0) {
        refused = true;
        tx.abort();
        return;
      }
      readSeqThenWrite();
    };
    const readSeqThenWrite = () => {
      const readSeq = meta.get(SEQ_KEY);
      readSeq.onsuccess = () => onSeq(readSeq.result);
    };
    const onSeq = (last: unknown) => {
      if (typeof last === 'number') {
        write(last);
        return;
      }
      // First add after the upgrade from version 1: continue after the highest stored seq.
      const all = entries.getAll() as IDBRequest<OutboxEntry[]>;
      all.onsuccess = () => write(all.result.reduce((max, e) => Math.max(max, e.seq), 0));
    };
    await done(tx);
    if (refused) {
      throw new SyncError('signing-out');
    }
    if (!stored) {
      throw new Error('indexeddb');
    }
    return stored;
  }

  async commit(writes: readonly OutboxWrite[]): Promise<boolean> {
    if (writes.length === 0) {
      return true;
    }
    const tx = this.db.transaction([STORE, META], 'readwrite', { durability: 'strict' });
    const entries = tx.objectStore(STORE);
    let checked = 0;
    let stale = false;
    const apply = () => {
      for (const w of writes) {
        if (w.op === 'replace') {
          entries.put({ ...w.entry, rev: w.expectedRev + 1 });
        } else {
          entries.delete(w.opId);
        }
      }
    };
    const flag = tx.objectStore(META).get(SIGNING_OUT_KEY);
    flag.onsuccess = () => {
      if (signOutTokens(flag.result).length > 0 && !stale) {
        stale = true;
        tx.abort();
      }
    };
    for (const w of writes) {
      const opId = w.op === 'replace' ? w.entry.opId : w.opId;
      const read = entries.get(opId) as IDBRequest<OutboxEntry | undefined>;
      read.onsuccess = () => {
        const current = read.result ? normalise(read.result) : null;
        if (stale) {
          return;
        }
        if (!current || current.rev !== w.expectedRev || current.userId !== this.userId) {
          stale = true;
          tx.abort();
          return;
        }
        checked += 1;
        if (checked === writes.length) {
          apply();
        }
      };
    }
    return done(tx);
  }

  addSigningOut(token: string): Promise<void> {
    return this.updateSigningOut((tokens) =>
      tokens.includes(token) ? tokens : [...tokens, token],
    );
  }

  removeSigningOut(tokens: readonly string[]): Promise<void> {
    return this.updateSigningOut((current) => current.filter((t) => !tokens.includes(t)));
  }

  async signingOutTokens(): Promise<string[]> {
    const tx = this.db.transaction(META, 'readonly');
    return signOutTokens(await request(tx.objectStore(META).get(SIGNING_OUT_KEY)));
  }

  /** Reads and writes the marks in one transaction, so two tabs never lose each other's. */
  /** One transaction: the mark is checked and the entries deleted together. */
  async clearForSignOut(token: string | null): Promise<boolean> {
    const tx = this.db.transaction([STORE, META], 'readwrite', { durability: 'strict' });
    const read = tx.objectStore(META).get(SIGNING_OUT_KEY);
    read.onsuccess = () => {
      if (token !== null && !signOutTokens(read.result).includes(token)) {
        tx.abort();
        return;
      }
      tx.objectStore(STORE).clear();
    };
    return done(tx);
  }

  private async updateSigningOut(change: (tokens: string[]) => string[]): Promise<void> {
    const tx = this.db.transaction(META, 'readwrite', { durability: 'strict' });
    const meta = tx.objectStore(META);
    const read = meta.get(SIGNING_OUT_KEY);
    read.onsuccess = () => {
      meta.put(change(signOutTokens(read.result)), SIGNING_OUT_KEY);
    };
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
  const open = indexedDB.open(outboxDatabaseName(userId), 2);
  open.onupgradeneeded = (event) => {
    const db = open.result;
    if (event.oldVersion < 1) {
      db.createObjectStore(STORE, { keyPath: 'opId' });
    }
    if (event.oldVersion < 2) {
      db.createObjectStore(META);
    }
  };
  const db = await request(open);
  return new IndexedDbOutboxStore(userId, db);
};
