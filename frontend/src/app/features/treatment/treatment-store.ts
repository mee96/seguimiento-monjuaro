import { computed, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { fromEvent, merge, filter, debounce, of, timer } from 'rxjs';
import { RecordsService } from '../../core/sync/records.service';
import { ReadProblem, RecordView, LoadResult } from '../../core/sync/records';
import { SyncService } from '../../core/sync/sync.service';
import { JsonObject } from '../../core/sync/sync-types';
import { NOW, ZONE } from '../../shared/clock';
import { local, shift } from './dates';
import {
  Change,
  contains,
  Decision,
  PrescriptionFields,
  validDay,
  validatePrescription,
} from './prescriptions';
import {
  doseValue,
  openDates,
  Administration,
  history,
  PlannedDose,
  Prescription,
} from './treatment';
import { administration, changed, plannedDose, prescription } from './mapping';
export { NOW, ZONE };

export type Table = 'prescription' | 'planned_dose' | 'administration';
type Row = Prescription | PlannedDose | Administration;
type Step = () => Promise<string>;
export type Save = () => Promise<void>;
function empty() {
  return {
    prescriptions: [] as Prescription[],
    plans: [] as PlannedDose[],
    records: [] as Administration[],
    loading: true,
    known: false,
    fromServer: false,
    problem: null as ReadProblem | null,
  };
}
@Injectable({ providedIn: 'root' })
export class TreatmentStore {
  readonly now = inject(NOW);
  readonly zone = inject(ZONE);
  private readonly reader = inject(RecordsService);
  private readonly sync = inject(SyncService);
  private readonly snapshot = signal(empty());
  readonly loading = computed(() => this.snapshot().loading);
  readonly known = computed(() => this.snapshot().known);
  readonly fromServer = computed(() => this.snapshot().fromServer);
  readonly problem = computed(() => this.snapshot().problem);
  readonly prescriptions = computed(() => this.snapshot().prescriptions);
  readonly records = computed(() => this.snapshot().records);
  get plans() {
    return this.snapshot().plans;
  }
  readonly items = computed(() => history(this.plans, this.records()));
  private metadata = new WeakMap<Row, Pick<RecordView, 'version' | 'status' | 'deleting'>>();
  private epoch = 0;
  private running?: Promise<void>;
  private waiting = false;
  private writing = 0;
  private revision = 0;
  private active = false;

  constructor() {
    this.reader.sessionEnded$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.epoch++;
      this.active = false;
      this.waiting = false;
      this.running = undefined;
      this.writing = 0;
      this.metadata = new WeakMap();
      this.snapshot.set(empty());
    });
    merge(
      this.reader.changes$.pipe(
        filter((t) => t === 'prescription' || t === 'planned_dose' || t === 'administration'),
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
        const reads = await Promise.allSettled([
          this.reader.load('prescription'),
          this.reader.load('planned_dose'),
          this.reader.load('administration'),
        ]);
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
          prescriptions: this.map(results[0], prescription.read).sort((a, b) =>
            a.startsOn.localeCompare(b.startsOn),
          ),
          plans: this.map(results[1], plannedDose.read).sort((a, b) =>
            a.plannedOn.localeCompare(b.plannedOn),
          ),
          records: this.map(results[2], administration.read),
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
  private map<T extends Row>(result: LoadResult, read: (row: JsonObject) => T) {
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
      this.known() &&
      !!meta &&
      !meta.deleting &&
      meta.status !== 'failed' &&
      meta.status !== 'conflict'
    );
  }
  async retry(table: Table, id: string) {
    const epoch = this.epoch;
    for (const entry of await this.sync.localEntries(table)) {
      if (epoch === this.epoch && entry.rowId === id && entry.state === 'failed')
        await this.sync.retryFailed(entry.opId);
    }
  }
  today() {
    return local(this.now(), this.zone()).day;
  }
  forDay(day: string) {
    return this.prescriptions().find((rx) => contains(rx, day));
  }
  replacement(previous: Prescription, start: string) {
    if (previous.endsOn && previous.endsOn < start)
      return { end: previous.endsOn, unchanged: true, plans: [] };
    const plans = openDates(this.plans, this.records()).filter(
      (p) => p.prescriptionId === previous.id && p.plannedOn >= start,
    );
    return { end: shift(start, -1), unchanged: false, plans };
  }
  // Keep the remaining steps and their ids in the open form only.
  private batch(steps: Step[]): Save {
    const epoch = this.epoch;
    return async () => {
      if (epoch !== this.epoch || !this.known()) throw new Error();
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
  private update(table: Table, row: Row, changes: JsonObject): Step {
    const version = this.metadata.get(row)?.version;
    return () => {
      const current = (
        table === 'prescription'
          ? this.prescriptions()
          : table === 'administration'
            ? this.records()
            : this.plans
      ).find((r) => r.id === row.id);
      if (!version || !current || !this.editable(current)) throw new Error();
      return this.sync.enqueueSave(table, row.id, version, changes);
    };
  }
  preparePrescription(fields: PrescriptionFields, change: Change, decision?: Decision) {
    const errors: Partial<PrescriptionFields & { decision: string }> = validatePrescription(
      fields,
      this.prescriptions(),
      change,
    );
    const steps: Step[] = [];
    let closing: string | undefined;
    if (change.mode === 'replace' && !errors.startsOn) {
      const { end, plans, unchanged } = this.replacement(change.previous, fields.startsOn);
      if (plans.length && !decision) errors.decision = 'Elige qué hacer con las fechas previstas.';
      if (decision === 'cancel') {
        if (plans.some((p) => !this.editable(p)))
          errors.decision = 'No se pueden cancelar fechas con cambios rechazados o en conflicto.';
        for (const plan of plans) steps.push(this.toggleStep(plan));
      }
      if (!unchanged) {
        const close = this.update('prescription', change.previous, { ends_on: end });
        steps.push(async () => {
          closing = await close();
          return closing;
        });
      }
    }
    if (Object.keys(errors).length) return { errors };
    const row = prescription.write({
      ...fields,
      id: change.mode === 'edit' ? change.previous.id : crypto.randomUUID(),
      doseMg: doseValue(fields.doseMg)!,
      intervalDays: Number(fields.intervalDays),
      endsOn: fields.endsOn || null,
    });
    if (change.mode === 'edit') {
      const diff = changed(prescription.write(change.previous), row);
      if (Object.keys(diff).length) steps.push(this.update('prescription', change.previous, diff));
    } else
      steps.push(() =>
        this.sync.enqueueInsert(
          'prescription',
          row,
          closing ? { dependsOn: [closing] } : undefined,
        ),
      );
    return { errors, save: steps.length ? this.batch(steps) : undefined };
  }
  addDates(rx: Prescription, days: string[], source: PlannedDose['source']) {
    if (
      !this.editable(rx) ||
      !this.prescriptions().includes(rx) ||
      new Set(days).size !== days.length ||
      days.some(
        (day) =>
          !validDay(day) || !contains(rx, day) || this.plans.some((p) => p.plannedOn === day),
      )
    )
      return;
    return this.batch(
      days.map((plannedOn) => {
        const row = plannedDose.write({
          id: crypto.randomUUID(),
          prescriptionId: rx.id,
          plannedOn,
          source,
          status: 'planned',
        });
        return () => this.sync.enqueueInsert('planned_dose', row);
      }),
    );
  }
  private toggleStep(plan: PlannedDose) {
    const save = this.update('planned_dose', plan, {
      status: plan.status === 'planned' ? 'cancelled' : 'planned',
    });
    return () => {
      if (this.records().some((a) => a.plannedDoseId === plan.id)) throw new Error();
      return save();
    };
  }
  toggle(plan: PlannedDose) {
    if (!this.editable(plan) || this.records().some((a) => a.plannedDoseId === plan.id)) return;
    return this.batch([this.toggleStep(plan)]);
  }
  injection(item: Administration, original?: Administration) {
    const row = administration.write(item);
    if (!original) return this.batch([() => this.sync.enqueueInsert('administration', row)]);
    const diff = changed(administration.write(original), row);
    return Object.keys(diff).length
      ? this.batch([this.update('administration', original, diff)])
      : undefined;
  }
}
