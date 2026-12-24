import { computed, inject, Injectable, signal } from '@angular/core';
import { instants, local, shift } from './dates';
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

import { NOW, ZONE } from '../../shared/clock';
export { NOW, ZONE };
@Injectable({ providedIn: 'root' })
export class TreatmentStore {
  readonly now = inject(NOW);
  readonly zone = inject(ZONE);
  today() {
    return local(this.now(), this.zone()).day;
  }
  private readonly base = this.today();
  private readonly list = signal<Prescription[]>([
    {
      id: 'sample',
      medication: 'Medicamento de ejemplo',
      doseMg: 1,
      intervalDays: 7,
      startsOn: shift(this.base, -23),
      endsOn: null,
      prescribedBy: '',
      notes: '',
    },
  ]);
  readonly prescriptions = this.list.asReadonly();
  private readonly schedule = signal<PlannedDose[]>(
    [-23, -16, -9, -2, 5, 12, 19, 26, 33].map((days, i) => ({
      id: 'p' + i,
      prescriptionId: 'sample',
      plannedOn: shift(this.base, days),
      status: i === 2 ? 'cancelled' : 'planned',
      source: 'generated',
    })),
  );
  get plans() {
    return this.schedule();
  }
  forDay(day: string) {
    return this.list().find((rx) => contains(rx, day));
  }
  replacement(
    previous: Prescription,
    start: string,
  ): { end: string; unchanged: boolean; plans: PlannedDose[] } {
    if (previous.endsOn && previous.endsOn < start)
      return { end: previous.endsOn, unchanged: true, plans: [] };
    const plans = openDates(this.plans, this.records()).filter(
      (p) => p.prescriptionId === previous.id && p.plannedOn >= start,
    );
    return { end: shift(start, -1), unchanged: false, plans };
  }
  applyPrescription(fields: PrescriptionFields, change: Change, decision?: Decision) {
    const errors: Partial<PrescriptionFields & { decision: string }> = validatePrescription(
      fields,
      this.list(),
      change,
    );
    if (Object.keys(errors).length) return errors;
    let list = this.list();
    if (change.mode === 'replace') {
      const { end, plans: affected } = this.replacement(change.previous, fields.startsOn);
      if (affected.length && !decision)
        return { decision: 'Elige qué hacer con las fechas previstas.' };
      if (decision === 'cancel')
        this.schedule.update((plans) =>
          plans.map((p) => (affected.includes(p) ? { ...p, status: 'cancelled' } : p)),
        );
      list = list.map((rx) => (rx.id === change.previous.id ? { ...rx, endsOn: end } : rx));
    }
    const next: Prescription = {
      ...fields,
      id: change.mode === 'edit' ? change.previous.id : crypto.randomUUID(),
      doseMg: doseValue(fields.doseMg)!,
      intervalDays: Number(fields.intervalDays),
      endsOn: fields.endsOn || null,
    };
    this.list.set(
      [...list.filter((rx) => rx.id !== next.id), next].sort((a, b) =>
        a.startsOn.localeCompare(b.startsOn),
      ),
    );
    return errors;
  }
  addDates(rx: Prescription, days: string[], source: PlannedDose['source']) {
    if (
      !this.list().includes(rx) ||
      new Set(days).size !== days.length ||
      days.some(
        (day) =>
          !validDay(day) || !contains(rx, day) || this.plans.some((p) => p.plannedOn === day),
      )
    )
      return false;
    const added: PlannedDose[] = days.map((plannedOn) => ({
      id: crypto.randomUUID(),
      prescriptionId: rx.id,
      plannedOn,
      source,
      status: 'planned',
    }));
    this.schedule.set(
      [...this.plans, ...added].sort((a, b) => a.plannedOn.localeCompare(b.plannedOn)),
    );
    return true;
  }
  toggle(plan: PlannedDose) {
    if (this.records().some((a) => a.plannedDoseId === plan.id)) return;
    this.schedule.update((plans) =>
      plans.map((p) =>
        p === plan ? { ...p, status: p.status === 'planned' ? 'cancelled' : 'planned' } : p,
      ),
    );
  }
  private readonly data = signal<Administration[]>([
    this.example(-23, 'p0', 'abdomen', 'left'),
    this.example(-15, 'p1', 'thigh', 'left'),
    this.example(-8, null, 'abdomen', 'right'),
  ]);
  readonly records = this.data.asReadonly();
  readonly items = computed(() => history(this.plans, this.records()));
  private example(
    days: number,
    plannedDoseId: string | null,
    site: Administration['site'],
    side: Administration['side'],
  ): Administration {
    const zone = this.zone();
    const instant = instants(shift(this.base, days), '09:10', zone)[0];
    return {
      id: crypto.randomUUID(),
      prescriptionId: 'sample',
      plannedDoseId,
      site,
      side,
      administeredAt: new Date(instant).toISOString(),
      administeredTz: zone,
      doseMg: 1,
      prescribedDoseMg: 1,
      doseNote: '',
      notes: '',
    };
  }
  apply(item: Administration) {
    this.data.update((records) => {
      const existing = records.find((r) => r.id === item.id);
      return existing
        ? records.map((r) =>
            r === existing
              ? {
                  ...item,
                  prescribedDoseMg:
                    r.prescriptionId === item.prescriptionId
                      ? r.prescribedDoseMg
                      : item.prescribedDoseMg,
                }
              : r,
          )
        : [item, ...records];
    });
  }
}
