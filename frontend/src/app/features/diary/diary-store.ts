import { computed, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LoadResult } from '../../core/sync/records';
import { JsonObject } from '../../core/sync/sync-types';
import { InconsistentRead, RecordStore, Step } from '../../shared/record-store';
import { Day, Diary, Entry, Section, sections } from './diary';
import {
  complete,
  dayPatch,
  fields,
  ignored,
  readDay,
  readSection,
  readSymptom,
  stateOf,
} from './diary-mapping';

const tables = ['diary_day', 'diary_section', 'diary_symptom'] as const;
type Table = (typeof tables)[number];
interface Row {
  id: string;
  table: Table;
  data: JsonObject;
}
type Calendar = Map<string, Row[]>;
function empty() {
  return { calendar: new Map() as Calendar };
}
function rowOf(table: Table, data: JsonObject): Row {
  const id = data['id'];
  if (typeof id !== 'string' || !id.trim()) throw new Error();
  return { id, table, data };
}
function belongs(row: Row, section: Section) {
  if (row.table === 'diary_day') return !section.symptoms;
  return (row.data['section'] ?? row.data['category']) === section.id;
}
function replace(rows: Row[], next: Row) {
  return [...rows.filter((r) => r.id !== next.id || r.table !== next.table), next];
}
export class ProtectedData extends Error {}
interface Change {
  table: Table;
  old?: Row;
  patch: JsonObject | null;
}
// Plan the complete section before touching the outbox. A null patch removes a row.
function plan(
  date: string,
  section: Section,
  existing: Row[],
  day: Row | undefined,
  dayId: string,
  before: Entry,
  draft: Entry,
  needsSection: boolean,
): Change[] {
  const registered = existing.find((r) => r.data['section'] === section.id);

  const next = { ...draft, symptoms: { ...draft.symptoms } };
  // An unfinished edit must not erase a previously complete symptom.
  for (const k of section.symptoms ?? [])
    if (next.symptoms[k] && !complete(next, k)) next.symptoms[k] = before.symptoms?.[k];
  const state = stateOf(section, next);
  const patch = dayPatch(section, before, next);
  const changedSymptoms = section.symptoms?.some((k) => {
    const a = before.symptoms?.[k],
      b = next.symptoms[k];
    return a?.intensity !== b?.intensity || a?.text !== b?.text;
  });
  if (
    !needsSection &&
    !Object.keys(patch).length &&
    !changedSymptoms &&
    state === stateOf(section, before)
  )
    return [];
  if (!state && !registered && !stateOf(section, before)) return [];

  const changes: Change[] = [];
  function change(table: Table, old: Row | undefined, patch: JsonObject | null) {
    if (!old || !patch || Object.keys(patch).length) changes.push({ table, old, patch });
  }
  if (!day) change('diary_day', undefined, { local_date: date, ...patch });
  else if (Object.keys(patch).length) change('diary_day', day, patch);
  if (!state && registered) {
    if (readSection(registered.data).protectedNotes) throw new ProtectedData();
    change('diary_section', registered, null);
  } else if (state && state !== registered?.data['state']) {
    change(
      'diary_section',
      registered,
      registered ? { state } : { day_id: dayId, section: section.id, state },
    );
  }
  for (const kind of section.symptoms ?? []) {
    const old = existing.find((r) => r.data['category'] === section.id && r.data['kind'] === kind);
    const v = next.symptoms[kind];
    if (!v?.intensity || !state || next.quick) {
      if (old && !ignored(old.data)) change('diary_symptom', old, null);
      continue;
    }
    if (old && ignored(old.data)) throw new ProtectedData();
    const delta: JsonObject = old ? {} : { day_id: dayId, category: section.id, kind };
    if (before.symptoms?.[kind]?.intensity !== v.intensity) delta['intensity'] = v.intensity;
    if (kind === 'other' && before.symptoms?.other?.text !== v.text) delta['kind_text'] = v.text!;
    change('diary_symptom', old, delta);
  }

  return changes;
}
const rank = { synced: 0, 'on-device': 1, failed: 2, conflict: 3 };
@Injectable({ providedIn: 'root' })
export class DiaryStore extends RecordStore<Row, ReturnType<typeof empty>> {
  private readonly queue = new Map<string, Promise<void>>();
  private readonly created = new Map<string, string>();
  private session = 0;
  constructor() {
    super(tables, empty);
    this.sync.sessionEnded$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.queue.clear();
      this.created.clear();
      this.session++;
    });
  }
  protected decode(results: LoadResult[]) {
    const { calendar } = empty();
    const dates = new Map<string, string>();
    for (const [i, table] of tables.entries()) {
      const result = results[i];
      const rows = this.map(
        {
          ...result,
          rows: result.rows.map((view) => {
            const raw = 'version' in view.row ? view.row['version'] : view.version;
            if (
              !(typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))) ||
              !Number.isSafeInteger(+raw) ||
              +raw < 1
            )
              throw new Error();
            return { ...view, version: +raw };
          }),
        },
        (data) => rowOf(table, data),
      );
      for (const row of rows) {
        const data = row.data;
        if (table === 'diary_day') {
          const { date } = readDay(data);
          dates.set(row.id, date);
          if (!calendar.has(date)) calendar.set(date, []);
          calendar.get(date)!.push(row);
        } else {
          if (table === 'diary_section') {
            if (data['section'] === 'hydration') continue;
            readSection(data);
          } else if (!ignored(data)) readSymptom(data);
          const parent = data['day_id'];
          if (typeof parent !== 'string' || !parent) throw new Error();
          const date = dates.get(parent);
          if (!date) throw new InconsistentRead();
          calendar.get(date)!.push(row);
        }
      }
    }
    return { calendar };
  }
  dateFor(id: string) {
    for (const [date, rows] of this.snapshot().calendar)
      if (rows.some((r) => r.table === 'diary_day' && r.id === id)) return date;
    return undefined;
  }
  private live(rows: Row[]) {
    return rows.filter((r) => !this.metadata.get(r)?.deleting);
  }
  private visible(row: Row) {
    return row.table !== 'diary_symptom' || !ignored(row.data);
  }
  private entry(rows: Row[], section: Section) {
    const entry: Entry = {};
    for (const row of this.live(rows)) {
      if (!belongs(row, section) || !this.visible(row)) continue;
      if (row.table === 'diary_day') {
        const { values } = readDay(row.data);
        for (const key of fields(section))
          if (values[key] !== undefined) Object.assign(entry, { [key]: values[key] });
      } else if (row.table === 'diary_section') {
        const { state } = readSection(row.data);
        if (state === 'recorded') entry.recorded = true;
        else entry.quick = state;
      } else {
        const { kind, value } = readSymptom(row.data);
        (entry.symptoms ??= {})[kind] = value;
      }
    }
    return entry;
  }
  readonly entries = computed(() => {
    const diary: Diary = {};
    for (const [date, rows] of this.snapshot().calendar) {
      const day: Day = {};
      for (const section of sections) {
        const entry = this.entry(rows, section);
        if (this.statusFor(date, section) === 'on-device') entry.pending = true;
        day[section.id] = entry;
      }
      diary[date] = day;
    }
    return diary;
  });
  private rows(date: string) {
    return this.snapshot().calendar.get(date) ?? [];
  }
  worst(date: string, section: Section) {
    const rows = this.rows(date);
    const duplicate = rows.filter((r) => r.table === 'diary_day').length > 1;
    const relevant = rows.filter(
      (r) =>
        this.visible(r) &&
        (belongs(r, section) ||
          (r.table === 'diary_day' &&
            (duplicate || (this.blocked(r) && r.data['version'] == null)))),
    );
    return relevant.sort((a, b) => rank[this.status(b)!] - rank[this.status(a)!])[0];
  }
  private blocked(row: Row) {
    return this.status(row) === 'failed' || this.status(row) === 'conflict';
  }
  statusFor(date: string, section: Section) {
    const row = this.worst(date, section);
    return row ? this.status(row) : undefined;
  }
  canEdit(date: string, section: Section) {
    const row = this.worst(date, section);
    return (
      this.known() &&
      (!row || !this.blocked(row)) &&
      this.rows(date).filter((r) => r.table === 'diary_day').length <= 1
    );
  }

  // The server keeps one section and one symptom of each kind per day. A new row waits for
  // the removal of the previous one, also when an earlier editor queued it.
  private async removals(date: string, table: Table, section: Section, patch: JsonObject) {
    const ids = this.rows(date)
      .filter((r) => r.table === table && belongs(r, section) && r.data['kind'] === patch['kind'])
      .map((r) => r.id);
    const entries = await this.sync.localEntries(table);
    return entries.filter((e) => e.kind === 'delete' && ids.includes(e.rowId)).map((e) => e.opId);
  }

  // Keep the bases the editor opened on. Only successful local steps advance its copy.
  open(date: string, section: Section) {
    const session = this.session;
    let rows = this.rows(date);
    let dependency: string | undefined;
    // A retry can still owe the section after its day was stored successfully.
    let needsSection = false;
    const save = async (draft: Entry) => {
      if (session !== this.session || !this.canEdit(date, section)) throw new Error();
      const existing = this.live(rows);
      const day =
        existing.find((r) => r.table === 'diary_day') ??
        this.rows(date).find((r) => r.table === 'diary_day' && r.id === this.created.get(date));
      const dayId = day?.id ?? crypto.randomUUID();

      const changes = plan(
        date,
        section,
        existing,
        day,
        dayId,
        this.entry(rows, section),
        draft,
        needsSection,
      );
      const steps: Step[] = changes.map(({ table, old, patch }) => async () => {
        const id = old?.id ?? (table === 'diary_day' ? dayId : crypto.randomUUID());
        const data = { ...old?.data, ...patch, id };
        const row = rowOf(table, data);
        const options = {
          dayId: table === 'diary_day' ? undefined : dayId,
          dependsOn: [
            ...(dependency ? [dependency] : []),
            ...(old ? [] : await this.removals(date, table, section, patch!)),
          ],
        };
        const version = old ? this.base(table, old) : 1;
        if (!version || session !== this.session) throw new Error();
        this.trackLocal(row, version, !patch);
        const op = !old
          ? await this.sync.enqueueInsert(table, data, options)
          : patch
            ? await this.sync.enqueueSave(table, id, version, patch, options)
            : await this.sync.enqueueDelete(table, id, version, options);
        if (session !== this.session) throw new Error();
        if (!old && table === 'diary_day') this.created.set(date, row.id);
        if (table === 'diary_day')
          needsSection = changes.some((c) => c.table === 'diary_section' && !c.old);
        if (table === 'diary_section') needsSection = false;
        dependency = op;
        rows = replace(rows, row);
        this.snapshot.update((s) => ({
          ...s,
          calendar: new Map(s.calendar).set(date, replace(this.rows(date), row)),
        }));
        return op;
      });
      if (!steps.length) return false;
      await this.batch(
        steps,
        rows.filter((r) => belongs(r, section) && this.visible(r)),
      )();
      return true;
    };
    return (draft: Entry) => {
      const result = (this.queue.get(date) ?? Promise.resolve()).then(() => save(draft));
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      this.queue.set(date, tail);
      void tail.then(() => {
        if (this.queue.get(date) === tail) this.queue.delete(date);
      });
      return result;
    };
  }
}
