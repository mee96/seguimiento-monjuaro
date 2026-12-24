import { inject, Injectable, InjectionToken, OnDestroy, signal } from '@angular/core';
import { Observable, Subject, Subscription } from 'rxjs';
import { SessionService, SessionState } from '../auth/session.service';
import { readStoredUserId } from '../auth/stored-session';
import { SESSION_STORE } from '../supabase/session-storage';
import { SUPABASE_CLIENT } from '../supabase/supabase-client';
import { indexedDbOutboxFactory } from './indexeddb-outbox-store';
import { OutboxStoreFactory } from './outbox-store';
import { SupabaseTransport } from './supabase-transport';
import { ChildOptions, GateResult, SyncEngine, SyncGate } from './sync-engine';
import { SyncTransport } from './sync-transport';
import {
  ConfirmedChange,
  EMPTY_SYNC_STATE,
  JsonObject,
  OutboxEntry,
  PendingSummaryItem,
  SyncConflict,
  SyncError,
  SyncState,
  SyncTable,
} from './sync-types';

/** Where each user's outbox lives. IndexedDB in the app; memory in tests. */
export const OUTBOX_STORE_FACTORY = new InjectionToken<OutboxStoreFactory>('OUTBOX_STORE_FACTORY', {
  providedIn: 'root',
  factory: () => indexedDbOutboxFactory,
});

export const SYNC_TRANSPORT = new InjectionToken<SyncTransport>('SYNC_TRANSPORT', {
  providedIn: 'root',
  factory: () => new SupabaseTransport(inject(SUPABASE_CLIENT)),
});

/** Milliseconds since the epoch. A token so tests can move the clock. */
export const SYNC_NOW = new InjectionToken<() => number>('SYNC_NOW', {
  providedIn: 'root',
  factory: () => () => Date.now(),
});

function toGate(state: SessionState): GateResult | null {
  switch (state) {
    case 'ready':
      return 'ready';
    case 'needs-totp':
    case 'totp-expired':
      return 'needs-totp';
    case 'signed-out':
      return 'needs-sign-in';
    case 'loading':
      return null;
  }
}

/**
 * The screens' entry point to saving data (P8, 7.1 to 7.3). Opens the outbox of the signed-in
 * user, sends it while the session is aal2 with a recent TOTP, and keeps it otherwise. It never
 * deletes the outbox: that is the sign-out protocol's job, after her explicit choice (P7).
 */
@Injectable({ providedIn: 'root' })
export class SyncService implements OnDestroy {
  private readonly session = inject(SessionService);
  private readonly store = inject(SESSION_STORE);
  private readonly openStore = inject(OUTBOX_STORE_FACTORY);
  private readonly transport = inject(SYNC_TRANSPORT);
  private readonly now = inject(SYNC_NOW);
  private readonly stateSignal = signal<SyncState>(EMPTY_SYNC_STATE);
  private readonly confirmedSubject = new Subject<ConfirmedChange>();
  private readonly entriesSubject = new Subject<SyncTable>();
  private readonly endedSubject = new Subject<void>();
  private readonly subscription: Subscription;
  private engine: Promise<SyncEngine> | null = null;
  private engineUser: string | null = null;
  private detach: (() => void)[] = [];

  /** Counts, pauses and whether everything is on the server. */
  readonly state = this.stateSignal.asReadonly();

  /** Rows the server confirmed, so a screen can show the server version. */
  readonly confirmed$: Observable<ConfirmedChange> = this.confirmedSubject.asObservable();

  /** A table whose entries on this device changed (added, confirmed, in conflict…). */
  readonly entriesChanged$: Observable<SyncTable> = this.entriesSubject.asObservable();

  /**
   * The session ended or another user signed in. Screens must drop every value they keep in
   * memory. The outbox itself stays until the sign-out protocol empties it (P7).
   */
  readonly sessionEnded$: Observable<void> = this.endedSubject.asObservable();

  private readonly gate: SyncGate = {
    check: async () =>
      toGate(this.session.state) ?? toGate(await this.session.refresh()) ?? 'needs-sign-in',
    refresh: async () => toGate(await this.session.refresh()) ?? 'needs-sign-in',
  };

  private readonly onOnline = () => void this.engine?.then((e) => e.kick());

  constructor() {
    globalThis.addEventListener?.('online', this.onOnline);
    this.subscription = this.session.state$.subscribe((state) => void this.onSession(state));
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener?.('online', this.onOnline);
    this.subscription.unsubscribe();
    void this.closeEngine();
  }

  enqueueInsert(table: SyncTable, row: JsonObject): Promise<string> {
    return this.withEngine((e) => e.enqueueInsert(table, row));
  }

  enqueueSave(
    table: SyncTable,
    id: string,
    baseVersion: number,
    changes: JsonObject,
    options?: ChildOptions,
  ): Promise<string> {
    return this.withEngine((e) => e.enqueueSave(table, id, baseVersion, changes, options));
  }

  enqueueDelete(
    table: SyncTable,
    id: string,
    baseVersion: number,
    options?: ChildOptions,
  ): Promise<string> {
    return this.withEngine((e) => e.enqueueDelete(table, id, baseVersion, options));
  }

  /** The entries of a table on this device, with values: only for showing them, never to log. */
  localEntries(table: SyncTable): Promise<OutboxEntry[]> {
    return this.engine ? this.engine.then((e) => e.localEntries(table)) : Promise.resolve([]);
  }

  /** The user whose outbox is open, or null. */
  get userId(): string | null {
    return this.engineUser;
  }

  conflicts(): Promise<SyncConflict[]> {
    return this.withEngine(async (e) => e.conflicts());
  }

  pendingSummary(): Promise<PendingSummaryItem[]> {
    return this.withEngine(async (e) => e.pendingSummary());
  }

  resolveKeepMine(opId: string): Promise<void> {
    return this.withEngine((e) => e.resolveKeepMine(opId));
  }

  resolveKeepServer(opId: string): Promise<void> {
    return this.withEngine((e) => e.resolveKeepServer(opId));
  }

  retryFailed(opId: string): Promise<void> {
    return this.withEngine((e) => e.retryFailed(opId));
  }

  pause(reason: 'locked' | 'signing-out'): Promise<void> {
    return this.withEngine(async (e) => e.pause(reason));
  }

  resume(reason: 'locked' | 'signing-out'): Promise<void> {
    return this.withEngine(async (e) => e.resume(reason));
  }

  /** Sends what can be sent now. Resolves when nothing more can be sent. */
  flush(): Promise<void> {
    return this.withEngine((e) => e.flush());
  }

  private async withEngine<T>(work: (engine: SyncEngine) => Promise<T>): Promise<T> {
    if (!this.engine) {
      throw new SyncError('closed');
    }
    return work(await this.engine);
  }

  private async onSession(state: SessionState): Promise<void> {
    if (state === 'loading') {
      return;
    }
    if (state === 'signed-out') {
      await this.closeEngine();
      return;
    }
    // aal1, an old TOTP or ready: the outbox opens, so changes can be kept; it sends only when ready.
    const userId = readStoredUserId(this.store);
    if (!userId) {
      await this.closeEngine();
      return;
    }
    if (userId !== this.engineUser) {
      await this.closeEngine();
      this.engineUser = userId;
      this.engine = this.openEngine(userId);
    }
    const engine = await this.engine;
    engine?.sessionChanged();
  }

  private async openEngine(userId: string): Promise<SyncEngine> {
    const engine = await SyncEngine.open({
      store: await this.openStore(userId),
      transport: this.transport,
      gate: this.gate,
      now: this.now,
      random: Math.random,
      newId: () => crypto.randomUUID(),
      setTimer: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    });
    this.detach = [
      engine.onState((s) => this.stateSignal.set(s)),
      engine.onConfirmed((c) => this.confirmedSubject.next(c)),
      engine.onEntriesChanged((t) => this.entriesSubject.next(t)),
    ];
    return engine;
  }

  private async closeEngine(): Promise<void> {
    const current = this.engine;
    this.engine = null;
    this.engineUser = null;
    for (const off of this.detach) {
      off();
    }
    this.detach = [];
    this.stateSignal.set(EMPTY_SYNC_STATE);
    if (current) {
      this.endedSubject.next();
      try {
        (await current).close();
      } catch {
        // It never opened; nothing to close.
      }
    }
  }
}
