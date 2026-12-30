import { sections, scales, changes, symptoms, severity } from '../diary/diary';
import { JsonObject, SyncConflict, SyncTable } from '../../core/sync/sync-types';
import { label, local, validDay } from '../../shared/dates';
import { decimal, kg, methods, parse, weight } from '../body/weight';
import { doseValue, sides, sites } from '../treatment/treatment';

const unreadable = 'No se puede mostrar este dato.';
type Format = (value: string, row: JsonObject, zone: string) => string;
type Link = 'day_id' | 'prescription_id' | 'planned_dose_id' | 'device_id' | 'zone_id';
export type ReferenceLabel = (column: Link, id: string) => string;
type Field = [string, string, (Format | 'flag')?];
interface Schema {
  name: string;
  fields: Field[];
}
function choice(options: Record<string, string>): Format {
  return (value) => (Object.hasOwn(options, value) ? options[value] : unreadable);
}
const day: Format = (value) => (validDay(value) ? label(value, { dateStyle: 'long' }) : unreadable);
const instant: Format = (value, row, zone) => {
  if (
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(
      value,
    ) ||
    !validDay(value.slice(0, 10))
  )
    return unreadable;
  const timeZone = 'administered_at' in row ? row['administered_tz'] : zone;
  if (typeof timeZone !== 'string') return unreadable;
  const { day, time } = local(new Date(value), timeZone);
  return (
    label(day, { dateStyle: 'long' }) +
    ('measured_at' in row ? ' · ' : ', ') +
    time +
    (timeZone === zone ? '' : ' (' + timeZone + ')')
  );
};
const dose: Format = (value) => {
  const n = doseValue(value);
  return n === null ? unreadable : n.toLocaleString('es-ES') + ' mg';
};
function amount(min: number, max: number, places: number, unit: string): Format {
  return (value) => {
    const n = parse(value, min, max, places);
    return n === null ? unreadable : decimal(n) + unit;
  };
}
const notes: Field = ['notes', 'Observaciones'];
const schemas: Partial<Record<SyncTable, Schema>> = {
  diary_day: {
    name: 'Diario',
    fields: [
      ['local_date', 'Día', day],
      ['overall', scales.overall, amount(1, 5, 0, '')],
      ['mood', scales.mood, amount(1, 5, 0, '')],
      ['energy', scales.energy, amount(1, 5, 0, '')],
      ['sleep_h', 'Horas de sueño', amount(0, 14, 1, ' h')],
      ['sleep_quality', scales.sleepQuality, amount(1, 5, 0, '')],
      ['appetite', scales.appetite, amount(1, 5, 0, '')],
      ['appetite_change', 'Cambio de apetito', choice(changes)],
      ['notes', 'Notas personales'],
    ],
  },
  diary_section: {
    name: 'Apartado',
    fields: [
      ['day_id', 'Día'],
      ['section', 'Apartado', choice(Object.fromEntries(sections.map((s) => [s.id, s.name])))],
      [
        'state',
        'Estado',
        choice({ recorded: 'Registrado', as_usual: 'Como siempre', no_symptoms: 'Sin síntomas' }),
      ],
    ],
  },
  diary_symptom: {
    name: 'Síntoma',
    fields: [
      ['day_id', 'Día'],
      ['category', 'Apartado', choice(Object.fromEntries(sections.map((s) => [s.id, s.name])))],
      ['kind', 'Síntoma', choice(symptoms)],
      ['kind_text', 'Otro'],
      ['intensity', 'Intensidad', choice(severity)],
    ],
  },
  administration: {
    name: 'Inyección',
    fields: [
      ['administered_at', 'Fecha y hora', instant],
      [
        'administered_tz',
        'Zona horaria',
        (v) => {
          new Intl.DateTimeFormat('es', { timeZone: v });
          return v;
        },
      ],
      ['dose_mg', 'Dosis', dose],
      ['prescribed_dose_mg', 'Dosis pautada', dose],
      ['site', 'Zona', choice(sites)],
      ['side', 'Lado', choice(sides)],
      ['dose_note', 'Motivo del cambio de dosis'],
      ['prescription_id', 'Pauta'],
      ['planned_dose_id', 'Fecha prevista'],
      notes,
    ],
  },
  prescription: {
    name: 'Pauta',
    fields: [
      ['starts_on', 'Desde', day],
      ['ends_on', 'Hasta', day],
      ['medication', 'Medicamento'],
      ['dose_mg', 'Dosis', dose],
      [
        'interval_days',
        'Intervalo',
        (v) =>
          /^(?:[1-9]|[12]\d|3[01])$/.test(v) ? v + (v === '1' ? ' día' : ' días') : unreadable,
      ],
      ['prescribed_by', 'Quién la indicó'],
      notes,
    ],
  },
  planned_dose: {
    name: 'Fecha prevista',
    fields: [
      ['planned_on', 'Fecha', day],
      ['status', 'Estado', choice({ planned: 'Prevista', cancelled: 'Cancelada' })],
      ['source', 'Origen', choice({ manual: 'Manual', generated: 'Generada desde la pauta' })],
      ['prescription_id', 'Pauta'],
      notes,
    ],
  },
  measurement_zone: {
    name: 'Zona de medición',
    fields: [
      ['name', 'Nombre'],
      ['side', 'Lado', choice({ none: 'Sin lado', left: 'Izquierdo', right: 'Derecho' })],
    ],
  },
  measurement_value: {
    name: 'Medida',
    fields: [
      ['measured_on', 'Día', day],
      ['zone_id', 'Zona'],
      ['value_cm', 'Medida', amount(10, 200, 1, ' cm')],
      ['is_historical', 'Histórico', 'flag'],
    ],
  },
  body_reading: {
    name: 'Pesaje',
    fields: [
      ['measured_at', 'Fecha y hora', instant],
      [
        'weight_kg',
        'Peso',
        (v) => {
          const n = weight(v);
          return n === null ? unreadable : kg(n);
        },
      ],
      ['method', 'Método', choice(methods)],
      ['device_id', 'Báscula'],
      ['is_repeat', 'Segunda toma seguida', 'flag'],
      ['is_historical', 'Histórico', 'flag'],
      ['fat_pct', 'Grasa', amount(3, 70, 1, ' %')],
      ['muscle_kg', 'Masa muscular', amount(0.01, 250, 2, ' kg')],
      ['water_pct', 'Agua corporal', amount(20, 80, 1, ' %')],
      [
        'visceral_fat',
        'Grasa visceral',
        (v) => {
          const n = parse(v, 0, 999.9, 1);
          return n === null ? unreadable : 'nivel ' + decimal(n);
        },
      ],
      ['notes', 'Notas'],
    ],
  },
  device: {
    name: 'Báscula',
    fields: [
      ['created_at', 'Fecha de alta', instant],
      ['name', 'Nombre'],
      [
        'kind',
        'Tipo',
        choice({ gym_scale: 'Báscula del gimnasio', home_scale: 'Báscula de casa', other: 'Otra' }),
      ],
      ['active', 'Activa', 'flag'],
    ],
  },
};
function display(
  row: JsonObject | null,
  [key, , format]: Field,
  zone: string,
  reference: ReferenceLabel,
) {
  const value = row?.[key];
  if (!row || value == null || value === '') return 'Sin indicar';
  if (!format) {
    if (typeof value !== 'string') return unreadable;
    return key === 'day_id' ||
      key === 'prescription_id' ||
      key === 'planned_dose_id' ||
      key === 'device_id' ||
      key === 'zone_id'
      ? reference(key, value)
      : value;
  }
  if (format === 'flag') return typeof value === 'boolean' ? (value ? 'Sí' : 'No') : unreadable;
  if (typeof value !== 'number' && typeof value !== 'string') return unreadable;
  try {
    return format(String(value), row, zone);
  } catch {
    return unreadable;
  }
}
export function compare(c: SyncConflict, zone: string, reference: ReferenceLabel) {
  const schema = schemas[c.table];
  if (!schema) return { conflict: c, title: 'Registro', blocks: [] };
  const mine = c.kind === 'save' ? { ...c.server, ...c.local } : c.local;
  const date = display(mine ?? c.server, schema.fields[0], zone, reference);
  const title =
    schema.name +
    (date === unreadable || date === 'Sin indicar'
      ? ''
      : c.table === 'measurement_zone'
        ? ' · ' + date
        : ' del ' + date.split(/,| · /)[0]);
  const blocks = [
    { heading: 'Tu cambio en este dispositivo', row: mine },
    { heading: 'Lo que hay en el servidor', row: c.server },
  ].map(({ heading, row }) => ({
    heading,
    fields: row
      ? schema.fields
          .filter(([key]) => c.type !== 'deleted' || Object.hasOwn(row, key))
          .map((field) => ({
            name: field[1],
            value: display(row, field, zone, reference),
            different: mine?.[field[0]] !== c.server?.[field[0]],
          }))
      : [],
  }));
  return { conflict: c, title, blocks };
}
