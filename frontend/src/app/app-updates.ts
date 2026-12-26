import { inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SwUpdate } from '@angular/service-worker';
import { filter, merge } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class AppUpdates {
  private readonly updates = inject(SwUpdate, { optional: true });
  private readonly pending = signal(false);
  readonly available = this.pending.asReadonly();

  constructor() {
    if (!this.updates?.isEnabled) return;
    merge(
      this.updates.versionUpdates.pipe(filter((event) => event.type === 'VERSION_READY')),
      this.updates.unrecoverable,
    )
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.pending.set(true));
  }

  check() {
    if (this.updates?.isEnabled) {
      // The app may have returned to the foreground without a connection.
      void this.updates.checkForUpdate().catch(() => undefined);
    }
  }

  reload() {
    window.location.reload();
  }
}
