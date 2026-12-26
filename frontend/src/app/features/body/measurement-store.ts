import { inject, Injectable, signal } from '@angular/core';
import { NOW, ZONE } from '../../shared/clock';
import { local, shift } from '../../shared/dates';
import { Measurement, ZoneId } from './measurements';

@Injectable({ providedIn: 'root' })
export class MeasurementStore {
  private readonly now = inject(NOW);
  private readonly zone = inject(ZONE);
  today() {
    return local(this.now(), this.zone()).day;
  }
  private readonly data = signal(this.examples());
  readonly rows = this.data.asReadonly();
  private examples() {
    const today = this.today();
    const example = (
      zoneId: ZoneId,
      offset: number,
      valueCm: number,
      isHistorical = false,
    ): Measurement => ({
      id: crypto.randomUUID(),
      zoneId,
      measuredOn: shift(today, offset),
      valueCm,
      isHistorical,
    });
    return [
      example('waist', -63, 81, true),
      example('waist', -35, 80),
      example('waist', -7, 79.5),
      example('hip', -35, 100),
      example('leftArm', -7, 28),
      example('rightArm', -7, 28.5),
      example('chest', -63, 92, true),
    ];
  }
  apply(changes: Omit<Measurement, 'id'>[]) {
    this.data.update((rows) => {
      const next = rows.slice();
      for (const change of changes) {
        const index = next.findIndex(
          (r) => r.zoneId === change.zoneId && r.measuredOn === change.measuredOn,
        );
        if (index < 0) next.push({ ...change, id: crypto.randomUUID() });
        else next[index] = { ...next[index], valueCm: change.valueCm };
      }
      return next;
    });
  }
}
