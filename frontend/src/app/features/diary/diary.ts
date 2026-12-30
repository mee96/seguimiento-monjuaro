import type { IconName } from '../../shared/icon';

export const scores = [1, 2, 3, 4, 5] as const;
export const intensities = [1, 2, 3] as const;
export const severity = { 1: 'Leve', 2: 'Moderada', 3: 'Intensa' };
export const changes = { less: 'Menos', same: 'Igual', more: 'Más' };
export const scales = {
  energy: 'Energía',
  sleepQuality: 'Descanso',
  mood: 'Ánimo',
  overall: 'Estado general',
  appetite: 'Apetito',
};
export const symptoms = {
  headache: 'Cabeza',
  abdominal: 'Abdominal',
  injection_site: 'Zona de inyección',
  joint: 'Articular',
  other: 'Otro',
  constipation: 'Estreñimiento',
  diarrhoea: 'Diarrea',
  nausea: 'Náuseas',
  vomiting: 'Vómitos',
  reflux: 'Reflujo',
  bloating: 'Hinchazón',
};
export type Symptom = keyof typeof symptoms;
type Scale = keyof typeof scales;
type Quick = 'as_usual' | 'no_symptoms';
export type SectionId =
  'energy' | 'general' | 'pain' | 'bowel' | 'digestive' | 'appetite' | 'notes';
export interface Section {
  id: SectionId;
  name: string;
  icon: IconName;
  quick?: Quick;
  fields?: (Scale | 'sleepH')[];
  symptoms?: Symptom[];
}
export const sections: Section[] = [
  {
    id: 'energy',
    name: 'Energía y descanso',
    icon: 'moon',
    quick: 'as_usual',
    fields: ['energy', 'sleepH', 'sleepQuality'],
  },
  { id: 'general', name: 'Ánimo', icon: 'heart', quick: 'as_usual', fields: ['mood', 'overall'] },
  {
    id: 'pain',
    name: 'Dolor',
    icon: 'flame',
    quick: 'no_symptoms',
    symptoms: ['headache', 'abdominal', 'injection_site', 'joint', 'other'],
  },
  {
    id: 'bowel',
    name: 'Intestinal',
    icon: 'gut',
    quick: 'no_symptoms',
    symptoms: ['constipation', 'diarrhoea', 'other'],
  },
  {
    id: 'digestive',
    name: 'Digestivo',
    icon: 'drop',
    quick: 'no_symptoms',
    symptoms: ['nausea', 'vomiting', 'reflux', 'bloating', 'other'],
  },
  { id: 'appetite', name: 'Apetito', icon: 'food', quick: 'as_usual', fields: ['appetite'] },
  { id: 'notes', name: 'Notas personales', icon: 'pen' },
];
interface Draft {
  intensity?: (typeof intensities)[number];
  text?: string;
}
export interface Entry extends Partial<Record<Scale, (typeof scores)[number]>> {
  quick?: Quick;
  pending?: boolean;
  recorded?: boolean;
  sleepH?: number;
  appetiteChange?: keyof typeof changes;
  notes?: string;
  symptoms?: Partial<Record<Symptom, Draft>>;
}
export type Day = Partial<Record<SectionId, Entry>>;
export type Diary = Record<string, Day>;
export function sleepStep(value: number | undefined, delta: number) {
  return value === undefined ? 7 : Math.max(0, Math.min(14, value + delta));
}
export function hours(value: number) {
  return Math.floor(value) + ' h' + (value % 1 ? ' 30' : '');
}
export function summary(section: Section, e: Entry) {
  const parts: string[] = [];
  function add(text: string, keepCase = false) {
    parts.push(parts.length && !keepCase ? text.toLowerCase() : text);
  }
  for (const field of section.fields ?? []) {
    const value = e[field];
    if (value !== undefined) add(field === 'sleepH' ? hours(value) : scales[field] + ' ' + value);
  }
  if (e.appetiteChange) add(changes[e.appetiteChange]);
  for (const key of section.symptoms ?? []) {
    const draft = e.symptoms?.[key];
    const label = key === 'other' ? draft?.text?.trim() : symptoms[key];
    if (draft?.intensity && label)
      add(label + ' ' + severity[draft.intensity].toLowerCase(), key === 'other');
  }
  if (e.notes?.trim()) add('Con notas');
  return parts.join(', ');
}
export function status(section: Section, entry: Entry) {
  if (entry.quick) return entry.quick === 'as_usual' ? 'usual' : 'none';
  return entry.recorded || summary(section, entry) ? 'recorded' : 'empty';
}
export function dayInfo(day: Day) {
  const states = sections.map((s) => status(s, day[s.id] ?? {}));
  const count = states.filter((s) => s !== 'empty').length;
  return { count, mark: states.includes('recorded') ? 'recorded' : count ? 'usual' : 'empty' };
}
export function hasValues(e: Entry) {
  return (
    Object.entries(e).some(
      ([key, value]) =>
        key !== 'pending' &&
        key !== 'recorded' &&
        key !== 'quick' &&
        key !== 'symptoms' &&
        value !== undefined &&
        value !== '',
    ) || Object.keys(e.symptoms ?? {}).length > 0
  );
}
export function resetEntry(e: Entry, quick?: Quick): Entry {
  return { pending: e.pending, quick };
}
export function edit(section: Section, entry: Entry, patch: Partial<Entry>) {
  const next = { ...entry, ...patch, recorded: undefined };
  if (summary(section, next)) next.quick = undefined;
  return next;
}
export function symptomPatch(entry: Entry, key: Symptom, draft?: Draft) {
  const next = { ...entry.symptoms };
  if (draft) next[key] = draft;
  else delete next[key];
  return { symptoms: next };
}
