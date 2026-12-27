import { FakeServer } from '../../core/sync/testing/fake-server';
import { instants, shift } from '../../shared/dates';
import { Reading, scales } from './weight';
import { writeReading } from './weight-mapping';
export function seedWeights(server: FakeServer, today: string, zone: string) {
  server.seed('device', {
    id: 'gym',
    kind: 'gym_scale',
    active: true,
    name: scales.gym,
    created_at: '2020-01-01T10:00Z',
  });
  function example(
    offset: number,
    time: string,
    weightKg: number,
    extra: Partial<Reading> = {},
  ): Reading {
    const [instant] = instants(shift(today, offset), time, zone);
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
  for (const r of [
    example(-43, '09:00', 73, { isHistorical: true }),
    example(-29, '08:00', 72, {
      method: 'bia',
      deviceId: 'gym',
      fatPct: 29.3,
      muscleKg: 44.15,
      waterPct: 51.7,
      visceralFat: 6,
    }),
    example(-29, '08:02', 72.2, { isRepeat: true, deviceId: 'gym' }),
    example(-1, '08:15', 71.2, { notes: 'Ejemplo de nota.' }),
  ])
    server.seed('body_reading', writeReading(r));
}
