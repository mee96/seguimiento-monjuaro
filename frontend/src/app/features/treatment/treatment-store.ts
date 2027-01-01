import { computed, inject, Injectable } from '@angular/core';
import { LoadResult } from '../../core/sync/records';
import { RecordStore, Step } from '../../shared/record-store';
import { JsonObject, RowRef } from '../../core/sync/sync-types';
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
function empty() {
  return {
    prescriptions: [] as Prescription[],
    plans: [] as PlannedDose[],
    records: [] as Administration[],
  };
}
@Injectable({ providedIn: 'root' })
export class TreatmentStore extends RecordStore<Row, ReturnType<typeof empty>> {
  constructor() {
    super(['prescription', 'planned_dose', 'administration'], empty);
  }
  protected decode(results: LoadResult[]) {
    return {
      prescriptions: this.map(results[0], prescription.read).sort((a, b) =>
        a.startsOn.localeCompare(b.startsOn),
      ),
      plans: this.map(results[1], plannedDose.read).sort((a, b) =>
        a.plannedOn.localeCompare(b.plannedOn),
      ),
      records: this.map(results[2], administration.read),
    };
  }
  readonly now = inject(NOW);
  readonly zone = inject(ZONE);
  readonly prescriptions = computed(() => this.snapshot().prescriptions);
  readonly records = computed(() => this.snapshot().records);
  get plans() {
    return this.snapshot().plans;
  }
  readonly items = computed(() => history(this.plans, this.records()));
  today() {
    return local(this.now(), this.zone()).day;
  }
  forDay(day: string) {
    return this.prescriptions().find((rx) => contains(rx, day));
  }
  /** The prescription in force or, without one, the next. */
  current() {
    const today = this.today();
    return this.forDay(today) ?? this.prescriptions().find((rx) => rx.startsOn > today);
  }
  upcoming() {
    const today = this.today();
    return openDates(this.plans, this.records()).some((plan) => plan.plannedOn >= today);
  }
  replacement(previous: Prescription, start: string, opening = this.plans) {
    if (previous.endsOn && previous.endsOn < start)
      return { end: previous.endsOn, unchanged: true, plans: [] };
    const plans = openDates(opening, this.records()).filter(
      (p) => p.prescriptionId === previous.id && p.plannedOn >= start,
    );
    return { end: shift(start, -1), unchanged: false, plans };
  }
  private update(table: Table, row: Row, changes: JsonObject): Step {
    return async () => {
      await this.checkRows([{ table, id: row.id }]);
      const version = this.base(table, row);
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
  preparePrescription(
    fields: PrescriptionFields,
    change: Change,
    decision?: Decision,
    opening = this.plans,
  ) {
    const errors: Partial<PrescriptionFields & { decision: string }> = validatePrescription(
      fields,
      this.prescriptions(),
      change,
    );
    const steps: Step[] = [];
    const targets: RowRef[] = [];
    let closing: string | undefined;
    if (change.mode === 'replace' && !errors.startsOn) {
      const { end, plans, unchanged } = this.replacement(change.previous, fields.startsOn, opening);
      if (plans.length && !decision) errors.decision = 'Elige qué hacer con las fechas previstas.';
      if (decision === 'cancel') {
        for (const plan of plans) {
          targets.push({ table: 'planned_dose', id: plan.id });
          steps.push(this.toggleStep(plan));
        }
      }
      if (!unchanged) {
        targets.push({ table: 'prescription', id: change.previous.id });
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
    return { errors, save: steps.length ? this.batch(steps, targets) : undefined };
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
      [{ table: 'prescription', id: rx.id }],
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
