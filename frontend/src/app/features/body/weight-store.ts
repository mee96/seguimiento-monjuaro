import { inject, Injectable, signal, computed } from '@angular/core';
import { instants, local, shift } from '../../shared/dates';
import { NOW, ZONE } from '../../shared/clock';
import { Reading, ordered, first } from './weight';

@Injectable({ providedIn: 'root' })
export class WeightStore {
  readonly now = inject(NOW);
  readonly zone = inject(ZONE);
  private readonly today = local(this.now(), this.zone()).day;
  private example(
    offset: number,
    time: string,
    weightKg: number,
    extra: Partial<Reading> = {},
  ): Reading {
    const [instant] = instants(shift(this.today, offset), time, this.zone());
    return {
      id: crypto.randomUUID(),
      measuredAt: new Date(instant).toISOString(),
      weightKg,
      method: 'weight_only',
      deviceId: null,
      isHistorical: false,
      isRepeat: false,
      notes: '',
      fatPct: null,
      muscleKg: null,
      waterPct: null,
      visceralFat: null,
      ...extra,
    };
  }
  private readonly data = signal([
    this.example(-43, '09:00', 73, { isHistorical: true }),
    this.example(-29, '08:00', 72, {
      method: 'bia',
      deviceId: 'gym',
      fatPct: 29.3,
      muscleKg: 44.15,
      waterPct: 51.7,
      visceralFat: 6,
    }),
    this.example(-29, '08:02', 72.2, { isRepeat: true, deviceId: 'gym' }),
    this.example(-1, '08:15', 71.2, { notes: 'Ejemplo de nota.' }),
  ]);
  readonly rows = computed(() => ordered(this.data()));
  readonly firsts = computed(() => this.rows().filter(first));
  apply(reading: Reading) {
    this.data.update((rows) => [...rows.filter((r) => r.id !== reading.id), reading]);
  }
}
