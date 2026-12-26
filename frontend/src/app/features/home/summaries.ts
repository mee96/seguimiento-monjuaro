import { difference, local, monthStart } from '../../shared/dates';
import { summaries, Measurement } from '../body/measurements';
import { Reading, weightDifference } from '../body/weight';
import { week } from '../diary/dates';
import { Diary, dayInfo } from '../diary/diary';
import { Administration, openDates, PlannedDose } from '../treatment/treatment';

export function treatmentSummary(today: string, plans: PlannedDose[], records: Administration[]) {
  const earliest = [...records]
    .sort((a, b) => Date.parse(a.administeredAt) - Date.parse(b.administeredAt))
    .at(0);
  const start = earliest && local(new Date(earliest.administeredAt), earliest.administeredTz).day;
  const open = openDates(plans, records);
  const next = open.find((p) => p.plannedOn >= today)?.plannedOn;
  return {
    first: start && { day: start, count: difference(today, start) + 1 },
    next: next && { day: next, remaining: difference(next, today) },
    past: open.filter((p) => p.plannedOn < today).length,
  };
}

export function diaryWeek(today: string, entries: Diary) {
  return week(today).map((day) => ({ day, count: dayInfo(entries[day] ?? {}).count }));
}

export function measurementSummary(today: string, rows: readonly Measurement[]) {
  const zones = summaries(rows);
  const from = monthStart(today);
  const until = monthStart(today, 1);
  const count = zones.filter((z) =>
    z.regular.some((r) => r.measuredOn >= from && r.measuredOn < until),
  ).length;
  const day = zones
    .flatMap((z) => (z.latest ? [z.latest.measuredOn] : []))
    .sort()
    .at(-1);
  const measured = zones.filter((z) => z.latest && z.latest.measuredOn === day);
  return { count, day, latest: measured.slice(0, 3), more: Math.max(0, measured.length - 3) };
}

export function weightSummary(firsts: readonly Reading[]) {
  const latest = firsts.at(-1);
  const base = firsts[0];
  return (
    latest && {
      latest,
      comparison:
        base && base !== latest ? { base, delta: weightDifference(latest, base) } : undefined,
    }
  );
}
