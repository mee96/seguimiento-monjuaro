import { difference, shift, validDay } from './dates';
import { doseValue, Prescription } from './treatment';

export type PrescriptionFields = Record<Exclude<keyof Prescription, 'id'>, string>;
export type Change = { mode: 'create' } | { mode: 'edit' | 'replace'; previous: Prescription };
export type Decision = 'cancel' | 'keep';

export { validDay } from './dates';
export function contains(rx: Prescription, day: string) {
  return rx.startsOn <= day && (!rx.endsOn || day <= rx.endsOn);
}
export function validatePrescription(
  fields: PrescriptionFields,
  list: Prescription[],
  change: Change,
) {
  const errors: Partial<PrescriptionFields> = {};
  const { medication, doseMg, intervalDays, startsOn, endsOn, prescribedBy, notes } = fields;
  if (!medication.trim() || medication.length > 120)
    errors.medication = 'Indica un medicamento de hasta 120 caracteres.';
  if (!doseValue(doseMg))
    errors.doseMg =
      'Indica una dosis mayor que 0 y hasta 999,99 mg, con dos decimales como máximo.';
  if (!/^\d+$/.test(intervalDays) || +intervalDays < 1 || +intervalDays > 31)
    errors.intervalDays = 'Indica un número entero entre 1 y 31.';
  if (!validDay(startsOn)) errors.startsOn = 'Indica la fecha de inicio.';
  else if (change.mode === 'replace' && startsOn <= change.previous.startsOn)
    errors.startsOn = 'La nueva pauta debe empezar después que la anterior.';
  if (endsOn && (!validDay(endsOn) || endsOn < startsOn))
    errors.endsOn = 'Indica una fecha igual o posterior al inicio.';
  if (!errors.startsOn && !errors.endsOn) {
    const from = change.mode === 'replace' ? change.previous.startsOn : startsOn;
    if (
      list.some(
        (rx) =>
          (change.mode === 'create' || rx.id !== change.previous.id) &&
          (!rx.endsOn || from <= rx.endsOn) &&
          (!endsOn || endsOn >= rx.startsOn),
      )
    ) {
      errors.startsOn = 'Ya hay una pauta en esas fechas.';
    }
  }
  if (prescribedBy.length > 120) errors.prescribedBy = 'Admite hasta 120 caracteres.';
  if (notes.length > 2000) errors.notes = 'Las notas admiten hasta 2000 caracteres.';
  return errors;
}

/** Twelve dates counted from the start of the prescription, never from the last injection. */
export function proposeDates(rx: Prescription, today: string, recorded: string[]) {
  const passed = Math.max(0, Math.ceil(difference(today, rx.startsOn) / rx.intervalDays));
  let first = shift(rx.startsOn, passed * rx.intervalDays);
  if (recorded.includes(first)) first = shift(first, rx.intervalDays);
  if (!contains(rx, first)) return null;
  const last = shift(first, 11 * rx.intervalDays);
  return { first, last: rx.endsOn && rx.endsOn < last ? rx.endsOn : last };
}

export function generateDates(rx: Prescription | undefined, first: string, last: string) {
  const errors: Partial<Record<'first' | 'last' | 'prescription', string>> = {};
  const days: string[] = [];
  if (!rx) errors.prescription = 'Elige una pauta.';
  const message = 'Indica una fecha dentro de la pauta.';
  if (!validDay(first) || (rx && !contains(rx, first))) errors.first = message;
  if (!validDay(last) || (rx && !contains(rx, last))) errors.last = message;
  else if (last < first) errors.last = 'La última fecha debe ser igual o posterior a la primera.';
  if (rx && !errors.first && !errors.last) {
    const count = Math.floor(difference(last, first) / rx.intervalDays) + 1;
    if (count > 60) errors.last = 'Elige un periodo de hasta 60 fechas.';
    else for (let i = 0; i < count; i++) days.push(shift(first, i * rx.intervalDays));
  }
  return { days, errors };
}
