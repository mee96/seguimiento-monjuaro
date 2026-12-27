import { local, validateMoment, MomentFields, momentFields, label } from '../../shared/dates';

export const estimates = [
  { key: 'fatPct', name: 'Grasa', unit: '%', min: 3, max: 70, places: 1 },
  { key: 'muscleKg', name: 'Masa muscular', unit: 'kg', min: 0.01, max: 250, places: 2 },
  { key: 'waterPct', name: 'Agua corporal', unit: '%', min: 20, max: 80, places: 1 },
  { key: 'visceralFat', name: 'Grasa visceral', unit: 'nivel', min: 0, max: 99, places: 1 },
] as const;
type Estimate = (typeof estimates)[number]['key'];
export const methods = { weight_only: 'Solo peso', bia: 'Con bioimpedancia' };
export const scales = { gym: 'Báscula del gimnasio', none: 'Sin indicar' };
interface Flags {
  isRepeat: boolean;
  isHistorical: boolean;
  notes: string;
}
export interface Reading extends Flags, Record<Estimate, number | null> {
  id: string;
  measuredAt: string;
  deviceId: string | null;
  weightKg: number;
  method: keyof typeof methods;
}
export interface Draft extends Flags, MomentFields, Record<Estimate, string> {
  weightKg: string;
  method: Reading['method'] | null;
  scale: keyof typeof scales | null;
}
export type Errors = Partial<Record<keyof Draft, string>>;
export function decimal(value: number | null | undefined) {
  return String(value ?? '').replace('.', ',');
}
export function kg(value: number) {
  return (
    value.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + ' kg'
  );
}
export function draft(zone: string, r?: Reading): Draft {
  return {
    ...momentFields(r ? new Date(r.measuredAt) : undefined, zone),
    method: r?.method ?? null,
    scale: r ? (r.deviceId ? 'gym' : 'none') : null,
    weightKg: decimal(r?.weightKg),
    fatPct: decimal(r?.fatPct),
    muscleKg: decimal(r?.muscleKg),
    waterPct: decimal(r?.waterPct),
    visceralFat: decimal(r?.visceralFat),
    isRepeat: r?.isRepeat ?? false,
    isHistorical: r?.isHistorical ?? false,
    notes: r?.notes ?? '',
  };
}
export function parse(raw: string, min: number, max: number, places: number) {
  const value = Number(raw.replace(',', '.'));
  return /^\d+(?:[.,]\d+)?$/.test(raw) &&
    (raw.split(/[.,]/)[1]?.length ?? 0) <= places &&
    value >= min &&
    value <= max
    ? value
    : null;
}
export function weight(raw: string) {
  return parse(raw, 30, 250, 2);
}
type Timed = Pick<Reading, 'id' | 'measuredAt' | 'isRepeat' | 'isHistorical'>;
export function ordered<T extends Timed>(rows: T[]) {
  return rows.slice().sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
}
export function first(r: Timed) {
  return !r.isHistorical && !r.isRepeat;
}
export function dateOf(r: Reading, zone: string) {
  return label(local(new Date(r.measuredAt), zone).day);
}
export function measuredInstant(moment: number, original?: Reading) {
  return original && Math.floor(Date.parse(original.measuredAt) / 60000) === moment / 60000
    ? original.measuredAt
    : new Date(moment).toISOString();
}
export function parent<T extends Timed>(rows: T[], r: Pick<Timed, 'measuredAt'>, zone: string) {
  const day = local(new Date(r.measuredAt), zone).day;
  return rows
    .slice()
    .reverse()
    .find(
      (a) =>
        first(a) &&
        Date.parse(a.measuredAt) < Date.parse(r.measuredAt) &&
        local(new Date(a.measuredAt), zone).day === day,
    );
}
export function groups(rows: Reading[], zone: string) {
  const sorted = ordered(rows);
  const map = new Map<Reading, Reading[]>();
  for (const r of sorted) {
    const head = r.isRepeat ? parent(sorted, r, zone) : undefined;
    if (head) map.get(head)?.push(r);
    else map.set(r, [r]);
  }
  return Array.from(map.values(), (items) => {
    const values = items.map((r) => Math.round(r.weightKg * 100));
    return {
      items,
      summary: items.map((r) => kg(r.weightKg)).join(' y '),
      spread: (Math.max(...values) - Math.min(...values)) / 100,
    };
  }).reverse();
}
export function validate(
  d: Draft,
  rows: Reading[],
  zone: string,
  now: Date,
  id: string,
  original?: Reading,
) {
  const { moment, errors: timeErrors } = validateMoment(d, zone, now);
  const errors: Errors = { ...timeErrors };
  if (!d.method) errors.method = 'Elige el tipo de pesaje.';
  if (!d.scale || (d.method === 'bia' && d.scale !== 'gym'))
    errors.scale = 'Indica con qué báscula se midió.';
  const weightKg = weight(d.weightKg);
  if (weightKg === null)
    errors.weightKg = 'Escribe un peso entre 30 y 250 kg, con dos decimales como máximo.';
  const data: Record<Estimate, number | null> = {
    fatPct: null,
    muscleKg: null,
    waterPct: null,
    visceralFat: null,
  };
  if (d.method === 'bia') {
    if (!estimates.some((f) => d[f.key]))
      errors.fatPct = 'Añade al menos un dato o elige «Solo peso».';
    for (const f of estimates) {
      if (!d[f.key]) continue;
      const max = f.key === 'muscleKg' ? (weightKg ?? 250) : f.max;
      data[f.key] = parse(d[f.key], f.min, max, f.places);
      if (data[f.key] === null)
        errors[f.key] =
          f.key === 'muscleKg'
            ? 'Escribe una masa muscular mayor que 0 kg y no superior al peso, con dos decimales como máximo.'
            : 'Escribe un valor entre ' +
              f.min +
              ' y ' +
              max +
              ' (' +
              f.unit +
              '), con un decimal como máximo.';
    }
  }
  if (d.notes.length > 2000) errors.notes = 'Las notas admiten hasta 2000 caracteres.';
  let reading: Reading | undefined;
  if (moment !== undefined) {
    const candidate = {
      id,
      measuredAt: measuredInstant(moment, original),
      isRepeat: d.isRepeat,
      isHistorical: d.isHistorical,
    };
    const others = rows.filter((r) => r.id !== id);
    if (d.isRepeat && !parent(ordered(others), candidate, zone))
      errors.isRepeat = 'No hay una primera toma anterior ese día.';
    const before = ordered(rows),
      after = ordered([...others, candidate]);
    if (
      others.some(
        (r) => r.isRepeat && parent(before, r, zone)?.id === id && !parent(after, r, zone),
      )
    )
      errors.day = 'Hay una segunda toma que depende de este pesaje.';
    if (!Object.keys(errors).length && weightKg !== null && d.method)
      reading = {
        ...candidate,
        ...data,
        weightKg,
        method: d.method,
        deviceId: d.scale === 'gym' ? 'gym' : null,
        notes: d.notes,
      };
  }
  return { errors, reading };
}

export function weightDifference(latest: Reading, base: Reading) {
  const delta = Math.round(latest.weightKg * 100) - Math.round(base.weightKg * 100);
  return (delta < 0 ? '−' : delta > 0 ? '+' : '') + kg(Math.abs(delta) / 100);
}
