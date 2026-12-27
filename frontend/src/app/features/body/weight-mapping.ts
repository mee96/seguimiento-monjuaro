import { JsonObject } from '../../core/sync/sync-types';
import { validDay } from '../../shared/dates';
import { Reading, parse, scales } from './weight';

function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid weight record');
}
function id(value: unknown) {
  check(typeof value === 'string' && value.trim());
  return value;
}
function instant(value: unknown) {
  check(
    typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(
        value,
      ) &&
      validDay(value.slice(0, 10)) &&
      Number.isFinite(Date.parse(value)),
  );
  return value;
}
function numberValue(value: unknown, min: number, max: number, places: number) {
  check(typeof value === 'number' || typeof value === 'string');
  const result = parse(String(value), min, max, places);
  check(result !== null);
  return result;
}
function optional(value: unknown, min: number, max: number, places = 1) {
  return value === null ? null : numberValue(value, min, max, places);
}
export function readReading(row: JsonObject): Reading {
  const { method, notes, is_repeat, is_historical, device_id } = row;
  check(method === 'bia' || method === 'weight_only');
  check(method !== 'bia' || device_id !== null);
  check(typeof is_repeat === 'boolean' && typeof is_historical === 'boolean');
  check(notes === null || (typeof notes === 'string' && [...notes].length <= 2000));
  const weightKg = numberValue(row['weight_kg'], 30, 250, 2);
  return {
    id: id(row['id']),
    measuredAt: instant(row['measured_at']),
    weightKg,
    method,
    deviceId: device_id === null ? null : id(device_id),
    notes: notes ?? '',
    isRepeat: is_repeat,
    isHistorical: is_historical,
    fatPct: optional(row['fat_pct'], 3, 70),
    muscleKg: optional(row['muscle_kg'], 0.01, weightKg, 2),
    waterPct: optional(row['water_pct'], 20, 80),
    visceralFat: optional(row['visceral_fat'], 0, 999.9),
  };
}
export function writeReading(r: Reading): JsonObject {
  const bia = r.method === 'bia';
  check(!bia || r.deviceId);
  return {
    id: r.id,
    measured_at: r.measuredAt,
    weight_kg: r.weightKg,
    method: r.method,
    device_id: r.deviceId,
    notes: r.notes || null,
    is_repeat: r.isRepeat,
    is_historical: r.isHistorical,
    fat_pct: bia ? r.fatPct : null,
    muscle_kg: bia ? r.muscleKg : null,
    water_pct: bia ? r.waterPct : null,
    visceral_fat: bia ? r.visceralFat : null,
  };
}
export function readDevice(row: JsonObject) {
  const { kind, active, name, created_at } = row;
  check(kind === 'gym_scale' || kind === 'home_scale' || kind === 'other');
  check(
    typeof active === 'boolean' &&
      typeof name === 'string' &&
      name.length &&
      [...name].length <= 80,
  );
  return {
    id: id(row['id']),
    gym: kind === 'gym_scale',
    active,
    name: kind === 'gym_scale' ? scales.gym : name,
    // The local insert has no server timestamp yet.
    createdAt: created_at === undefined ? undefined : instant(created_at),
  };
}
export type Device = ReturnType<typeof readDevice>;
