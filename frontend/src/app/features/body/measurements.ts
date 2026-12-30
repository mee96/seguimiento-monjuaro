import { validDay } from '../../shared/dates';
import { parse } from './weight';

const arm = 'En el punto medio entre el hombro y el codo, con el brazo relajado.';
const thigh =
  'A medio camino entre la ingle y la rodilla, con el peso repartido en las dos piernas.';
export const zones = [
  {
    id: 'neck',
    name: 'Cuello (opcional)',
    guide: 'Justo debajo de la nuez, con la cinta horizontal y sin apretar.',
  },
  {
    id: 'chest',
    name: 'Pecho',
    guide: 'A la altura de los pezones, con la cinta horizontal y los brazos relajados.',
  },
  {
    id: 'waist',
    name: 'Cintura',
    guide: 'En la parte más estrecha, entre la última costilla y el ombligo, sin apretar.',
  },
  {
    id: 'abdomen',
    name: 'Abdomen',
    guide: 'A la altura del ombligo, con la cinta horizontal y el abdomen relajado.',
  },
  {
    id: 'hip',
    name: 'Cadera',
    guide: 'En la parte más ancha de los glúteos, con los pies juntos.',
  },
  { id: 'leftArm', name: 'Brazo izquierdo', guide: arm },
  { id: 'rightArm', name: 'Brazo derecho', guide: arm },
  { id: 'leftThigh', name: 'Muslo izquierdo', guide: thigh },
  { id: 'rightThigh', name: 'Muslo derecho', guide: thigh },
] as const;
export type ZoneId = (typeof zones)[number]['id'];
export interface Measurement {
  id: string;
  zoneId: ZoneId;
  measuredOn: string;
  valueCm: number;
  isHistorical: boolean;
}
export function cm(value: number) {
  return value.toLocaleString('es-ES', { minimumFractionDigits: 1 }) + ' cm';
}
export function change(latest: Measurement, base: Measurement) {
  const delta = Math.round(latest.valueCm * 10) - Math.round(base.valueCm * 10);
  return (delta < 0 ? '−' : delta > 0 ? '+' : '') + cm(Math.abs(delta) / 10);
}
export function summaries(rows: readonly Measurement[]) {
  return zones.map((zone) => {
    const history = rows
      .filter((r) => r.zoneId === zone.id)
      .sort((a, b) => b.measuredOn.localeCompare(a.measuredOn));
    const regular = history.filter((r) => !r.isHistorical);
    return { ...zone, history, regular, base: regular.at(-1), latest: regular.at(0) };
  });
}
export type Entries = Partial<Record<ZoneId, { raw: string; correction?: Measurement }>>;
export const conflict =
  'Ya hay una medida de esta zona ese día. Pulsa «Corregir» si quieres cambiarla.';
export function check(
  day: string,
  today: string,
  entries: Entries,
  rows: readonly Measurement[],
  historical: boolean,
) {
  const errors: Partial<Record<ZoneId | 'day' | 'empty', string>> = {};
  if (!validDay(day)) errors.day = 'Elige un día.';
  else if (day > today) errors.day = 'El día no puede ser posterior a hoy.';
  const changes: Omit<Measurement, 'id'>[] = [];
  for (const { id: zoneId } of zones) {
    const entry = entries[zoneId];
    if (!entry) continue;
    const { raw, correction } = entry;
    const existing = rows.find((r) => r.zoneId === zoneId && r.measuredOn === day);
    const valueCm = parse(raw, 10, 200, 1);
    if (existing?.id !== correction?.id) errors[zoneId] = conflict;
    else if (valueCm === null)
      errors[zoneId] = 'Escribe una medida entre 10 y 200 cm, con un decimal como máximo.';
    else
      changes.push({
        zoneId,
        measuredOn: day,
        valueCm,
        isHistorical: correction?.isHistorical ?? historical,
      });
  }
  if (!Object.keys(entries).length) errors.empty = 'Escribe al menos una medida.';
  return { errors, changes: Object.keys(errors).length ? [] : changes };
}
