import { inject, Injectable, OnDestroy } from '@angular/core';
import { map, merge, Observable, Subscription } from 'rxjs';
import { SessionService, SessionState } from '../auth/session.service';
import { LoadResult, overlay, ReadProblem } from './records';
import { SYNC_TRANSPORT, SyncService } from './sync.service';
import { TransportError } from './sync-transport';
import { JsonObject, SyncTable } from './sync-types';

function problemFor(state: SessionState): ReadProblem | null {
  switch (state) {
    case 'ready':
      return null;
    case 'needs-totp':
    case 'totp-expired':
      return 'needs-totp';
    case 'signed-out':
    case 'loading':
      return 'needs-sign-in';
  }
}

function problemFromError(error: TransportError): ReadProblem {
  if (error.httpStatus === 0) {
    return 'offline';
  }
  if (error.httpStatus === 401) {
    return 'needs-sign-in';
  }
  if (error.code === '42501') {
    return 'needs-totp';
  }
  return 'error';
}

function cacheKey(table: SyncTable, filter: JsonObject): string {
  const sorted = Object.keys(filter)
    .sort()
    .map((k) => [k, filter[k]]);
  return `${table}:${JSON.stringify(sorted)}`;
}

/**
 * What the screens read (7.1): the server rows of a table with this device's pending changes
 * on top, and the status of each row. What was read is kept in memory for this session only,
 * never on the device (P9), and dropped when the session ends or another user signs in.
 */
@Injectable({ providedIn: 'root' })
export class RecordsService implements OnDestroy {
  private readonly sync = inject(SyncService);
  private readonly session = inject(SessionService);
  private readonly transport = inject(SYNC_TRANSPORT);
  private readonly cache = new Map<string, JsonObject[]>();
  private readonly subscription: Subscription;

  /** A table whose rows may have changed: on this device or confirmed by the server. */
  readonly changes$: Observable<SyncTable> = merge(
    this.sync.entriesChanged$,
    this.sync.confirmed$.pipe(map((c) => c.table)),
  );

  /** The session ended or another user signed in: drop every value kept in memory. */
  readonly sessionEnded$: Observable<void> = this.sync.sessionEnded$;

  constructor() {
    this.subscription = this.sync.sessionEnded$.subscribe(() => this.cache.clear());
  }

  ngOnDestroy(): void {
    this.subscription.unsubscribe();
    this.cache.clear();
  }

  /** Rows of a table matching every column of filter, oldest first, with pending changes on top. */
  async load(table: SyncTable, filter: JsonObject = {}): Promise<LoadResult> {
    const userAtStart = this.sync.userId;
    const key = cacheKey(table, filter);
    let state = this.session.state;
    if (state === 'loading') {
      state = await this.session.refresh();
    }
    let problem = problemFor(state);
    let fromServer = false;
    let serverRows: JsonObject[] = [];
    if (problem === null && userAtStart) {
      // Read as the outbox owner only: a sign-in of someone else meanwhile gets 'wrong-user'.
      const transport = this.transport.forOwner?.(userAtStart) ?? this.transport;
      const result = await transport.list(table, filter);
      if (result.ok) {
        serverRows = result.value;
        fromServer = true;
      } else {
        problem = problemFromError(result.error);
        if (problem === 'needs-sign-in') {
          // Signs out if the server no longer accepts the session, so the screen does not stay
          // half open.
          void this.session.recheck();
        }
      }
    }
    if (this.sync.userId !== userAtStart || !userAtStart) {
      // The user changed during the read, or no outbox is open: show nothing of anyone.
      return { rows: [], fromServer: false, problem: problem ?? 'needs-sign-in' };
    }
    if (fromServer) {
      this.cache.set(key, serverRows);
    } else {
      serverRows = this.cache.get(key) ?? [];
    }
    const entries = await this.sync.localEntries(table);
    return { rows: overlay(serverRows, entries, filter), fromServer, problem };
  }
}
