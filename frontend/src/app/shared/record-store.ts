import { computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { fromEvent, merge, filter, debounce, of, timer } from 'rxjs';
import { RecordsService } from '../core/sync/records.service';
import { ReadProblem, RecordView, LoadResult } from '../core/sync/records';
import { SyncService } from '../core/sync/sync.service';
import { JsonObject, SyncTable } from '../core/sync/sync-types';
export type Step = () => Promise<string>;
export type Save = () => Promise<void>;

export abstract class RecordStore<Row extends object, Data extends object> {
  protected abstract decode(results: LoadResult[]): Data;
  private empty() {
    return {
      ...this.initial(),
      loading: true,
      known: false,
      fromServer: false,
      problem: null as ReadProblem | null,
    };
  }
  private readonly reader = inject(RecordsService);
  protected readonly sync = inject(SyncService);
  protected readonly snapshot;
  readonly loading = computed(() => this.snapshot().loading);
  readonly known = computed(() => this.snapshot().known);
  readonly fromServer = computed(() => this.snapshot().fromServer);
  readonly problem = computed(() => this.snapshot().problem);
  protected metadata = new WeakMap<Row, Pick<RecordView, 'version' | 'status' | 'deleting'>>();
  private epoch = 0;
  private running?: Promise<void>;
  private waiting = false;
  private writing = 0;
  private revision = 0;
  private active = false;

  constructor(
    private readonly tables: readonly SyncTable[],
    private readonly initial: () => Data,
    private readonly requiresRead = true,
  ) {
    this.snapshot = signal(this.empty());
    this.reader.sessionEnded$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.epoch++;
      this.active = false;
      this.waiting = false;
      this.running = undefined;
      this.writing = 0;
      this.metadata = new WeakMap();
      this.snapshot.set(this.empty());
    });
    merge(
      this.reader.changes$.pipe(
        filter((t) => this.tables.includes(t)),
        // Local writes set a single waiting flag. Group the following server
        // confirmations until the queue drains or the stream goes quiet.
        debounce(() => (this.writing || !this.sync.state().pending ? of(0) : timer(300))),
      ),
      fromEvent(window, 'online'),
      fromEvent(document, 'visibilitychange').pipe(filter(() => !document.hidden)),
    )
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        if (this.active) void this.reload();
      });
    this.start();
  }
  start() {
    if (!this.active || this.problem() === 'needs-totp' || this.problem() === 'needs-sign-in')
      void this.reload();
  }
  reload(): Promise<void> {
    this.active = true;
    this.waiting = true;
    if (this.writing) return Promise.resolve();
    return (this.running ??= this.drain(this.epoch));
  }
  private async drain(epoch: number) {
    // Let SyncService open the signed-in user's outbox before the first read.
    await Promise.resolve();
    while (this.waiting && !this.writing && epoch === this.epoch) {
      this.waiting = false;
      const revision = this.revision;
      try {
        const reads = await Promise.allSettled(this.tables.map((table) => this.reader.load(table)));
        // A send retry can notify us on every offline read. Only a new
        // local batch or session invalidates this entire in-flight snapshot.
        if (epoch !== this.epoch || revision !== this.revision || this.writing) continue;
        const results = reads.map((result) => {
          if (result.status === 'rejected') throw new Error();
          return result.value;
        });
        const fromServer = results.every((r) => r.fromServer);
        const problem = results.find((r) => r.problem)?.problem ?? null;
        this.snapshot.set({
          loading: false,
          fromServer,
          known: fromServer || this.known(),
          problem,
          ...this.decode(results),
        });
      } catch {
        if (epoch === this.epoch && revision === this.revision)
          this.snapshot.update((s) => ({
            ...s,
            loading: false,
            fromServer: false,
            problem: 'error',
          }));
      }
    }
    if (epoch === this.epoch) this.running = undefined;
  }
  protected map<T extends Row>(result: LoadResult, read: (row: JsonObject) => T) {
    return result.rows.map(({ row, version, status, deleting }) => {
      const value = read(row);
      this.metadata.set(value, { version, status, deleting });
      return value;
    });
  }
  status(row: Row) {
    return this.metadata.get(row)?.status;
  }
  editable(row: Row) {
    const meta = this.metadata.get(row);
    return (
      (!this.requiresRead || this.known()) &&
      !!meta &&
      !meta.deleting &&
      meta.status !== 'failed' &&
      meta.status !== 'conflict'
    );
  }
  async retry(table: SyncTable, id: string) {
    const epoch = this.epoch;
    for (const entry of await this.sync.localEntries(table)) {
      if (epoch === this.epoch && entry.rowId === id && entry.state === 'failed')
        await this.sync.retryFailed(entry.opId);
    }
  }
  // Keep the remaining steps and their ids in the open form only.
  protected batch(steps: Step[]): Save {
    const epoch = this.epoch;
    return async () => {
      if (epoch !== this.epoch || (this.requiresRead && !this.known())) throw new Error();
      if (this.running) this.waiting = true;
      this.revision++;
      this.writing++;
      try {
        while (steps.length) {
          if (epoch !== this.epoch) throw new Error();
          await steps[0]();
          steps.shift();
        }
      } finally {
        if (epoch === this.epoch) {
          this.writing--;
          if (!this.writing && this.waiting) void this.reload();
        }
      }
    };
  }
}
