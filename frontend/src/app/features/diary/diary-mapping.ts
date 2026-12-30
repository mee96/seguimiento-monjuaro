import { JsonObject, JsonValue } from '../../core/sync/sync-types';
import { validDay } from '../../shared/dates';
import { Entry, Section, sections, Symptom, summary } from './diary';

const columns = {
  overall: 'overall',
  mood: 'mood',
  energy: 'energy',
  sleepH: 'sleep_h',
  sleepQuality: 'sleep_quality',
  appetite: 'appetite',
  appetiteChange: 'appetite_change',
  notes: 'notes',
};
type Field = keyof typeof columns;
export function fields(section: Section): Field[] {
  if (section.id === 'notes') return ['notes'];
  if (section.id === 'appetite') return ['appetite', 'appetiteChange'];
  return section.fields ?? [];
}
function number(value: JsonValue, min: number, max: number, step = 1) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)))
    throw new Error();
  const n = Number(value);
  if (n < min || n > max || n % step !== 0) throw new Error();
  return n;
}
function text(value: JsonValue, max = Infinity) {
  if (typeof value !== 'string' || [...value].length > max) throw new Error();
  return value;
}
export function readDay(row: JsonObject) {
  const date = text(row['local_date']);
  if (!validDay(date)) throw new Error();
  const values: Entry = {};
  for (const key of Object.keys(columns) as Field[]) {
    const v = row[columns[key]];
    if (v == null) continue;
    if (key === 'notes') values.notes = text(v, 2000);
    else if (key === 'appetiteChange') {
      if (v !== 'less' && v !== 'same' && v !== 'more') throw new Error();
      values.appetiteChange = v;
    } else if (key === 'sleepH') values.sleepH = number(v, 0, 14, 0.5);
    else values[key] = number(v, 1, 5) as Entry['energy'];
  }
  return { date, values };
}
export function dayPatch(section: Section, before: Entry, after: Entry) {
  const patch: JsonObject = {};
  for (const key of fields(section)) {
    const value =
      after.quick || (key === 'notes' && !after.notes?.trim()) ? null : (after[key] ?? null);
    if (value !== (before[key] ?? null)) patch[columns[key]] = value;
  }
  return patch;
}
export function readSection(row: JsonObject) {
  const section = sections.find((s) => s.id === row['section']);
  const state = row['state'];
  if (!section || (state !== 'recorded' && (!section.quick || state !== section.quick)))
    throw new Error();
  return { section, state, protectedNotes: row['section_notes'] != null } as const;
}
export function ignored(row: JsonObject) {
  return number(row['intensity'], 0, 3) === 0;
}
export function readSymptom(row: JsonObject) {
  const section = sections.find((s) => s.id === row['category']);
  const kind = section?.symptoms?.find((k) => k === row['kind']);
  if (!section || !kind) throw new Error();
  const intensity = number(row['intensity'], 1, 3) as 1 | 2 | 3;
  return {
    section,
    kind,
    value: kind === 'other' ? { intensity, text: text(row['kind_text'], 120) } : { intensity },
  };
}
export function complete(entry: Entry, key: Symptom) {
  const v = entry.symptoms?.[key];
  return !!v?.intensity && (key !== 'other' || !!v.text?.trim());
}
export function incomplete(section: Section, entry: Entry) {
  return section.symptoms?.some((k) => entry.symptoms?.[k] && !complete(entry, k)) ?? false;
}
export function stateOf(section: Section, entry: Entry) {
  return entry.quick ?? (summary(section, entry) || entry.recorded ? 'recorded' : null);
}
