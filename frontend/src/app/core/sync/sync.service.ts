import { inject, Injectable, InjectionToken, OnDestroy, signal } from '@angular/core';
import { Observable, Subject, Subscription } from 'rxjs';
import { SessionService, SessionState } from '../auth/session.service';
import { readStoredUserId } from '../auth/stored-session';
import { SESSION_STORE } from '../supabase/session-storage';
import { SUPABASE_CLIENT } from '../supabase/supabase-client';
import { indexedDbOutboxFactory } from './indexeddb-outbox-store';
import { OutboxStoreFactory } from './outbox-store';
import { SupabaseTransport } from './supabase-transport';
import { EnqueueOptions, GateResult, SignOutHold, SyncEngine, SyncGate } from './sync-engine';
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
  factory: () => {
    const session = inject(SessionService);
    return new SupabaseTransport(inject(SUPABASE_CLIENT), () => session.credentials());
  },
});

/** Milliseconds since the epoch. A token so tests can move the clock. */
export const SYNC_NOW = new InjectionToken<() => number>('SYNC_NOW', {
  providedIn: 'root',
  factory: () => () => Date.now(),
});

/**
 * A lock shared by every tab of the same browser profile (Web Locks API), so only one tab sends
 * a user's outbox at a time. Where the browser has none, each tab sends on its own: the
 * conditional writes of the outbox still keep a late tab from undoing another's work.
 */
export const SYNC_SEND_LOCK = new InjectionToken<
  ((userId: string, fn: () => Promise<void>, wait: boolean) => Promise<boolean>) | null
>('SYNC_SEND_LOCK', {
  providedIn: 'root',
  factory: () => {
    const locks = globalThis.navigator?.locks;
    if (!locks) {
      return null;
    }
    return async (userId, fn, wait) =>
      locks.request(`monjuaro-sync-${userId}`, { ifAvailable: !wait }, async (lock) => {
        if (!lock) {
          return false;
        }
        await fn();
        return true;
      });
  },
});

/**
 * One Web Lock per sign-out under way, so a mark left by a tab that reloaded or closed in the
 * middle is recognised and removed. Where the browser has no Web Locks, every mark counts until
 * she cancels or signs out in that tab.
 */
export const SYNC_SIGN_OUT_HOLD = new InjectionToken<((userId: string) => SignOutHold) | null>(
  'SYNC_SIGN_OUT_HOLD',
  {
    providedIn: 'root',
    factory: () => {
      const locks = globalThis.navigator?.locks;
      if (!locks) {
        return null;
      }
      return (userId) => {
        const name = (token: string) => `monjuaro-sign-out-${userId}-${token}`;
        return {
          hold: (token) =>
            new Promise<() => void>((granted) => {
              void locks.request(
                name(token),
                () => new Promise<void>((release) => granted(() => release())),
              );
            }),
          held: async (tokens) => {
            const names = new Set(((await locks.query()).held ?? []).map((l) => l.name));
            return tokens.filter((t) => names.has(name(t)));
          },
        };
      };
    },
  },
);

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
 * user, sends it while the session is ready, and keeps it otherwise. It never
 * deletes the outbox: that is the sign-out protocol's job, after her explicit choice (P7).
 */
@Injectable({ providedIn: 'root' })
export class SyncService implements OnDestroy {
  private readonly session = inject(SessionService);
  private readonly store = inject(SESSION_STORE);
  private readonly openStore = inject(OUTBOX_STORE_FACTORY);
  private readonly transport = inject(SYNC_TRANSPORT);
  private readonly now = inject(SYNC_NOW);
  private readonly sendLock = inject(SYNC_SEND_LOCK);
  private readonly signOutHold = inject(SYNC_SIGN_OUT_HOLD);
  private readonly stateSignal = signal<SyncState>(EMPTY_SYNC_STATE);
  private readonly confirmedSubject = new Subject<ConfirmedChange>();
  private readonly entriesSubject = new Subject<SyncTable>();
  private readonly endedSubject = new Subject<void>();
  private readonly subscription: Subscription;
  private engine: Promise<SyncEngine> | null = null;
  private engineUser: string | null = null;
  /** Bumped whenever the outbox changes hands, so an outbox opened for an old session is dropped. */
  private generation = 0;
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
    refresh: async () => toGate(await this.session.recheck()) ?? 'needs-sign-in',
  };

  private readonly onOnline = () =>
    void this.engine?.then(
      (e) => e.kick(),
      () => undefined,
    );

  constructor() {
    globalThis.addEventListener?.('online', this.onOnline);
    this.subscription = this.session.state$.subscribe((state) => void this.onSession(state));
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener?.('online', this.onOnline);
    this.subscription.unsubscribe();
    void this.closeEngine();
  }

  enqueueInsert(
    table: SyncTable,
    row: JsonObject,
    options?: Pick<EnqueueOptions, 'dependsOn'>,
  ): Promise<string> {
    return this.withEngine((e) => e.enqueueInsert(table, row, options));
  }

  enqueueSave(
    table: SyncTable,
    id: string,
    baseVersion: number,
    changes: JsonObject,
    options?: EnqueueOptions,
  ): Promise<string> {
    return this.withEngine((e) => e.enqueueSave(table, id, baseVersion, changes, options));
  }

  enqueueDelete(
    table: SyncTable,
    id: string,
    baseVersion: number,
    options?: EnqueueOptions,
  ): Promise<string> {
    return this.withEngine((e) => e.enqueueDelete(table, id, baseVersion, options));
  }

  /** The entries of a table on this device, with values: only for showing them, never to log. */
  localEntries(table: SyncTable): Promise<OutboxEntry[]> {
    return this.engineUser
      ? this.withEngine(async (e) => e.localEntries(table))
      : Promise.resolve([]);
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

  /** rev: SyncConflict.rev of the conflict she was shown. */
  resolveKeepMine(opId: string, rev: number): Promise<void> {
    return this.withEngine((e) => e.resolveKeepMine(opId, rev));
  }

  /** rev: SyncConflict.rev of the conflict she was shown. */
  resolveKeepServer(opId: string, rev: number): Promise<void> {
    return this.withEngine((e) => e.resolveKeepServer(opId, rev));
  }

  discardFailed(opId: string, rev: number): Promise<void> {
    return this.withEngine((e) => e.discardFailed(opId, rev));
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

  /**
   * Sign-out, step one (P7): stops sending, refuses new changes, waits for what was already
   * being stored or sent and returns what is still only on this device, read again from it.
   */
  beginSignOut(): Promise<PendingSummaryItem[]> {
    return this.withEngine((e) => e.beginSignOut());
  }

  /** She stays signed in: changes are accepted and sent again. */
  finishSignOut(options: { readonly discard: boolean }): Promise<void> {
    return this.withEngine((e) => e.finishSignOut(options));
  }

  cancelSignOut(): Promise<void> {
    return this.withEngine((e) => e.cancelSignOut());
  }

  /** Sends what can be sent now. Resolves when nothing more can be sent. */
  flush(): Promise<void> {
    return this.withEngine((e) => e.flush());
  }

  private async withEngine<T>(work: (engine: SyncEngine) => Promise<T>): Promise<T> {
    return work(await this.currentEngine());
  }

  /**
   * The open outbox. If it failed to open (IndexedDB unavailable for a moment), it is opened
   * again here, once for every call made meanwhile, and only while the stored session is still
   * the one of its user: after a sign-out or another sign-in, none is opened.
   */
  private currentEngine(): Promise<SyncEngine> {
    if (this.engine) {
      return this.engine;
    }
    const userId = this.engineUser;
    if (!userId || readStoredUserId(this.store) !== userId) {
      return Promise.reject(new SyncError('closed'));
    }
    return this.startEngine(userId);
  }

  /** Opens the outbox of userId. A failed opening is forgotten, so the next call tries again. */
  private startEngine(userId: string): Promise<SyncEngine> {
    const generation = ++this.generation;
    const opening = this.openEngine(userId, generation);
    this.engine = opening;
    opening.catch(() => {
      if (this.engine === opening) {
        this.engine = null;
      }
    });
    return opening;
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
      this.startEngine(userId);
    }
    let engine: SyncEngine;
    const opening = this.currentEngine();
    try {
      engine = await opening;
    } catch {
      // It could not open: the next call opens it again.
      return;
    }
    if (opening === this.engine) {
      engine.sessionChanged();
    }
  }

  private async openEngine(userId: string, generation: number): Promise<SyncEngine> {
    const lock = this.sendLock;
    const engine = await SyncEngine.open({
      store: await this.openStore(userId),
      // Every request is sent with the token of a session checked to be this user's.
      transport: this.transport.forOwner?.(userId) ?? this.transport,
      gate: this.gate,
      now: this.now,
      random: Math.random,
      newId: () => crypto.randomUUID(),
      setTimer: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
      // Checked right before every request: the client sends with whatever session is stored
      // now, which another sign-in (here or in another tab) may have replaced.
      currentUserId: () => (generation === this.generation ? readStoredUserId(this.store) : null),
      sendLock: lock ? (fn, wait) => lock(userId, fn, wait) : undefined,
      signOutHold: this.signOutHold?.(userId),
    });
    if (generation !== this.generation) {
      // The session changed while the outbox was opening: this one is not used.
      engine.close();
      throw new SyncError('closed');
    }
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
    this.generation += 1;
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
