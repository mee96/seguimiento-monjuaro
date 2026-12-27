import { JsonObject } from '../../core/sync/sync-types';
import { validDay } from './dates';
import { Prescription, PlannedDose, Administration, doseValue, sites, sides } from './treatment';

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid treatment record');
}
function text(value: unknown, limit = Infinity) {
  check(typeof value === 'string' && [...value].length <= limit);
  return value;
}
function required(value: unknown, limit?: number) {
  const result = text(value, limit);
  check(result.trim());
  return result;
}
function optional(value: unknown, limit = 2000) {
  return value == null ? '' : text(value, limit);
}
function day(value: unknown) {
  const result = required(value);
  check(validDay(result));
  return result;
}
function dose(value: unknown) {
  check(typeof value === 'number' || typeof value === 'string');
  const result = doseValue(String(value));
  check(result !== null);
  return result;
}
function choice<T extends string>(value: unknown, options: readonly T[]): T {
  const result = options.find((option) => option === value);
  check(result);
  return result;
}

export const prescription = {
  read(r: JsonObject): Prescription {
    const intervalDays = r['interval_days'];
    const startsOn = day(r['starts_on']);
    const endsOn = r['ends_on'] === null ? null : day(r['ends_on']);
    check(!endsOn || endsOn >= startsOn);
    check(
      typeof intervalDays === 'number' &&
        Number.isInteger(intervalDays) &&
        intervalDays >= 1 &&
        intervalDays <= 31,
    );
    return {
      id: required(r['id']),
      medication: required(r['medication'], 120),
      doseMg: dose(r['dose_mg']),
      intervalDays,
      startsOn,
      endsOn,
      prescribedBy: optional(r['prescribed_by'], 120),
      notes: optional(r['notes']),
    };
  },
  write(p: Prescription): JsonObject {
    return {
      id: p.id,
      medication: p.medication,
      dose_mg: p.doseMg,
      interval_days: p.intervalDays,
      starts_on: p.startsOn,
      ends_on: p.endsOn,
      prescribed_by: p.prescribedBy || null,
      notes: p.notes || null,
    };
  },
};
export const plannedDose = {
  read(r: JsonObject): PlannedDose {
    return {
      id: required(r['id']),
      prescriptionId: required(r['prescription_id']),
      plannedOn: day(r['planned_on']),
      status: choice(r['status'], ['planned', 'cancelled']),
      source: choice(r['source'], ['generated', 'manual']),
      notes: optional(r['notes']),
    };
  },
  write(p: PlannedDose): JsonObject {
    return {
      id: p.id,
      prescription_id: p.prescriptionId,
      planned_on: p.plannedOn,
      status: p.status,
      source: p.source,
      notes: p.notes || null,
    };
  },
};
export const administration = {
  read(r: JsonObject): Administration {
    const administeredTz = required(r['administered_tz']);
    new Intl.DateTimeFormat('es', { timeZone: administeredTz });
    const instant = required(r['administered_at']);
    check(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(instant) &&
        validDay(instant.slice(0, 10)),
    );
    return {
      id: required(r['id']),
      prescriptionId: required(r['prescription_id']),
      plannedDoseId: r['planned_dose_id'] === null ? null : required(r['planned_dose_id']),
      administeredAt: new Date(instant).toISOString(),
      administeredTz,
      doseMg: dose(r['dose_mg']),
      prescribedDoseMg: dose(r['prescribed_dose_mg']),
      site: choice(r['site'], Object.keys(sites) as (keyof typeof sites)[]),
      side: choice(r['side'], Object.keys(sides) as (keyof typeof sides)[]),
      doseNote: optional(r['dose_note']),
      notes: optional(r['notes']),
    };
  },
  write(a: Administration): JsonObject {
    return {
      id: a.id,
      prescription_id: a.prescriptionId,
      planned_dose_id: a.plannedDoseId,
      administered_at: a.administeredAt,
      administered_tz: a.administeredTz,
      dose_mg: a.doseMg,
      prescribed_dose_mg: a.prescribedDoseMg,
      site: a.site,
      side: a.side,
      dose_note: a.doseNote || null,
      notes: a.notes || null,
    };
  },
};
export function changed(before: JsonObject, after: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) =>
        key !== 'id' &&
        before[key] !== value &&
        (key !== 'prescribed_dose_mg' || before['prescription_id'] !== after['prescription_id']),
    ),
  );
}
