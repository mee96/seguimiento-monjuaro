import { computed, inject, Injectable, InjectionToken, signal } from '@angular/core';
import { instants, local, shift } from './dates';
import { Administration, history, PlannedDose, Prescription } from './treatment';

export const NOW = new InjectionToken<() => Date>('Current instant', {
  factory: () => () => new Date(),
});
export const ZONE = new InjectionToken<() => string>('Device zone', {
  factory: () => () => Intl.DateTimeFormat().resolvedOptions().timeZone,
});

@Injectable({ providedIn: 'root' })
export class TreatmentStore {
  readonly now = inject(NOW);
  readonly zone = inject(ZONE);
  today() {
    return local(this.now(), this.zone()).day;
  }
  private readonly base = this.today();
  readonly prescription: Prescription = {
    id: 'sample',
    medication: 'Medicamento de ejemplo',
    doseMg: 1,
    intervalDays: 7,
    startsOn: shift(this.base, -23),
    endsOn: null,
  };
  readonly plans: PlannedDose[] = [-23, -16, -9, -2, 5, 12, 19, 26, 33].map((days, i) => ({
    id: 'p' + i,
    prescriptionId: this.prescription.id,
    plannedOn: shift(this.base, days),
    status: i === 2 ? 'cancelled' : 'planned',
  }));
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
      prescriptionId: this.prescription.id,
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
            r === existing ? { ...item, prescribedDoseMg: r.prescribedDoseMg } : r,
          )
        : [item, ...records];
    });
  }
}
