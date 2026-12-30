import { JsonObject } from '../../core/sync/sync-types';
import { validDay } from '../../shared/dates';
import { Measurement, ZoneId, zones } from './measurements';
import { parse } from './weight';

const definitions: Record<ZoneId, [string, string, number]> = {
  neck: ['Cuello', 'none', 1],
  chest: ['Pecho', 'none', 2],
  waist: ['Cintura', 'none', 3],
  abdomen: ['Abdomen', 'none', 4],
  hip: ['Cadera', 'none', 5],
  leftArm: ['Brazo', 'left', 6],
  rightArm: ['Brazo', 'right', 7],
  leftThigh: ['Muslo', 'left', 8],
  rightThigh: ['Muslo', 'right', 9],
};
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid measurement record');
}
function id(value: unknown) {
  check(typeof value === 'string' && value.trim());
  return value;
}
export function readZone(row: JsonObject) {
  const { name, side } = row;
  check(typeof name === 'string' && name.length && [...name].length <= 60);
  check(side === 'left' || side === 'right' || side === 'none');
  const match = zones.find((z) => definitions[z.id][0] === name && definitions[z.id][1] === side);
  return { id: id(row['id']), key: match?.id, name: match?.name };
}
export type Zone = ReturnType<typeof readZone>;
export function writeZone(key: ZoneId, zoneId: string): JsonObject {
  const [name, side, sort_order] = definitions[key];
  return {
    id: zoneId,
    name,
    side,
    sort_order,
    view: 'front',
    tape_instructions: null,
    active: true,
  };
}
export function readValue(row: JsonObject, zoneId: ZoneId): Measurement {
  const { measured_on, value_cm, is_historical } = row;
  check(typeof measured_on === 'string' && validDay(measured_on));
  check(typeof is_historical === 'boolean');
  check(typeof value_cm === 'string' || typeof value_cm === 'number');
  const valueCm = parse(String(value_cm), 10, 200, 1);
  check(valueCm !== null);
  return {
    id: id(row['id']),
    zoneId,
    measuredOn: measured_on,
    valueCm,
    isHistorical: is_historical,
  };
}
export function writeValue(r: Measurement, zoneId: string): JsonObject {
  return {
    id: r.id,
    zone_id: zoneId,
    session_id: null,
    measured_on: r.measuredOn,
    value_cm: r.valueCm,
    is_historical: r.isHistorical,
  };
}
