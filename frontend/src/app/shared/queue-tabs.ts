import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject } from 'rxjs';
import { SyncService } from '../core/sync/sync.service';

// The engine reads the shared outbox on flush. Only send a wake-up, never row data.
@Injectable({ providedIn: 'root' })
export class QueueTabs {
  private readonly sync = inject(SyncService);
  private readonly refreshed = new Subject<void>();
  readonly changes$ = this.refreshed.asObservable();
  constructor() {
    if (!window.BroadcastChannel) return;
    const channel = new BroadcastChannel('outbox-changed');
    this.sync.entriesChanged$.pipe(takeUntilDestroyed()).subscribe(() => channel.postMessage(null));
    channel.onmessage = () => {
      if (this.sync.userId)
        void this.sync.flush().then(
          () => this.refreshed.next(),
          () => undefined,
        );
    };
    inject(DestroyRef).onDestroy(() => channel.close());
  }
}
