import { FakeServer } from '../../core/sync/testing/fake-server';
import { shift } from '../../shared/dates';
import { Measurement, ZoneId } from './measurements';
import { writeZone, writeValue } from './measurement-mapping';
export function seedMeasurements(server: FakeServer, today: string) {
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
  for (const r of [
    example('waist', -63, 81, true),
    example('waist', -35, 80),
    example('waist', -7, 79.5),
    example('hip', -35, 100),
    example('leftArm', -7, 28),
    example('rightArm', -7, 28.5),
    example('chest', -63, 92, true),
  ]) {
    if (!server.rows('measurement_zone').has(r.zoneId))
      server.seed('measurement_zone', writeZone(r.zoneId, r.zoneId));
    server.seed('measurement_value', writeValue(r, r.zoneId));
  }
}
