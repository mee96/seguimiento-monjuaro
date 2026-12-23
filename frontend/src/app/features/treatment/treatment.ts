import { difference, instants, label, local } from './dates';

export interface Prescription {
  id: string;
  medication: string;
  doseMg: number;
  intervalDays: number;
  startsOn: string;
  endsOn: string | null;
}
export interface PlannedDose {
  id: string;
  prescriptionId: string;
  plannedOn: string;
  status: 'planned' | 'cancelled';
}
export const sites = { abdomen: 'Abdomen', thigh: 'Muslo', arm: 'Brazo' };
export const sides = { left: 'izquierdo', right: 'derecho' };
export interface Administration {
  id: string;
  prescriptionId: string;
  plannedDoseId: string | null;
  administeredAt: string;
  administeredTz: string;
  doseMg: number;
  prescribedDoseMg: number;
  site: keyof typeof sites;
  side: keyof typeof sides;
  doseNote: string;
  notes: string;
}
export interface Draft {
  day: string;
  time: string;
  occurrence: number | null;
  plannedDoseId: string | null;
  dose: string;
  doseNote: string;
  notes: string;
  site: Administration['site'] | null;
  side: Administration['side'] | null;
}
export function openDates(plans: PlannedDose[], records: Administration[], editing?: string) {
  return plans
    .filter(
      (p) =>
        p.status === 'planned' &&
        !records.some((a) => a.id !== editing && a.plannedDoseId === p.id),
    )
    .sort((a, b) => a.plannedOn.localeCompare(b.plannedOn));
}
export function nearest(day: string, plans: PlannedDose[]) {
  if (!day) return null;
  return (
    [...plans].sort(
      (a, b) =>
        Math.abs(difference(day, a.plannedOn)) - Math.abs(difference(day, b.plannedOn)) ||
        a.plannedOn.localeCompare(b.plannedOn),
    )[0]?.id ?? null
  );
}
export function doseValue(text: string) {
  const value = Number(text.replace(',', '.'));
  return /^\d{1,3}([.,]\d{1,2})?$/.test(text) && value > 0 ? value : null;
}
export function validate(
  d: Draft,
  zone: string,
  now: Date,
  prescribed: number,
  plans: PlannedDose[],
) {
  const errors: Partial<Record<keyof Draft, string>> = {};
  if (!d.day) errors.day = 'Elige un día.';
  if (!d.time) errors.time = 'Indica la hora.';
  const choices = instants(d.day, d.time, zone);
  const moment = choices.length === 1 ? choices[0] : choices[d.occurrence ?? -1];
  if (d.day && d.time) {
    if (!choices.length) errors.time = 'Esa hora no existe ese día por el cambio de hora.';
    else if (moment === undefined) errors.occurrence = 'Elige cuál de las dos horas fue.';
    else if (moment > now.getTime() + 300000) errors.time = 'Esa hora todavía no ha llegado.';
  }
  if (d.plannedDoseId !== null && !plans.some((p) => p.id === d.plannedDoseId))
    errors.plannedDoseId = 'Elige una fecha disponible.';
  const dose = doseValue(d.dose);
  if (dose === null)
    errors.dose = 'Indica una dosis mayor que 0 y hasta 999,99 mg, con dos decimales como máximo.';
  else if (dose !== prescribed && !d.doseNote.trim())
    errors.doseNote = 'Indica el motivo del cambio.';
  if (d.doseNote.length > 2000) errors.doseNote = 'El motivo admite hasta 2000 caracteres.';
  if (!d.site) errors.site = 'Elige la zona.';
  if (!d.side) errors.side = 'Elige el lado.';
  if (d.notes.length > 2000) errors.notes = 'Las observaciones admiten hasta 2000 caracteres.';
  return { errors, moment, dose };
}
export function history(plans: PlannedDose[], records: Administration[]) {
  const items = records.map((record) => {
    const { day, time } = local(new Date(record.administeredAt), record.administeredTz);
    const plan = plans.find((p) => p.id === record.plannedDoseId);
    const diff = plan ? difference(day, plan.plannedOn) : 0;
    const distance = Math.abs(diff) === 1 ? 'Un día' : Math.abs(diff) + ' días';
    return {
      day,
      time,
      record,
      plan,
      offset: diff ? distance + (diff > 0 ? ' después' : ' antes') + ' de la prevista' : '',
    };
  });
  const pending = openDates(plans, records).map((plan) => ({
    day: plan.plannedOn,
    time: '',
    plan,
    record: null,
    offset: '',
  }));
  return [...items, ...pending].sort(
    (a, b) =>
      b.day.localeCompare(a.day) ||
      b.time.localeCompare(a.time) ||
      (b.record?.administeredAt ?? '').localeCompare(a.record?.administeredAt ?? ''),
  );
}
export type Entry = ReturnType<typeof history>[number];
export function calendarDay(day: string, today: string, items: Entry[]) {
  const here = items.filter((i) => i.day === day);
  const actual = here.some((i) => i.record);
  const planned = here.some((i) => !i.record);
  const past = day < today;
  const name = [
    label(day),
    actual && 'inyección administrada',
    planned && (past ? 'prevista sin registrar' : 'inyección prevista'),
    day === today && 'hoy',
  ]
    .filter(Boolean)
    .join(', ');
  return {
    day,
    name,
    today: day === today,
    enabled: actual || planned,
    mark: (actual ? '✓' : '') + (planned ? (past ? '?' : '•') : ''),
    filled: actual,
    border: planned ? (past ? 'dashed' : 'solid') : 'none',
  };
}
