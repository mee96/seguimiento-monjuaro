import { difference, local, monthStart, shift } from '../../shared/dates';
import { Measurement } from './measurements';
import { Reading } from './weight';

export interface Point {
  x: number;
  day: string;
  time?: string;
  value: number;
  historical: boolean;
}

export function weighIns(
  rows: Pick<Reading, 'measuredAt' | 'weightKg' | 'isRepeat' | 'isHistorical'>[],
  zone: string,
): Point[] {
  return rows
    .filter((r) => !r.isRepeat)
    .map((r) => {
      const instant = new Date(r.measuredAt);
      return {
        x: instant.getTime(),
        ...local(instant, zone),
        value: r.weightKg,
        historical: r.isHistorical,
      };
    })
    .sort((a, b) => a.x - b.x);
}

// Duplicate zones from two devices can disagree. Keep both records in the
// history and never pick a winner for an ambiguous day.
export function daily(rows: Measurement[]) {
  const days = new Map<string, Point | null>();
  for (const { measuredOn: day, valueCm: value, isHistorical: historical } of rows) {
    const prior = days.get(day);
    if (prior === undefined)
      days.set(day, { day, x: difference(day, '1970-01-01'), value, historical });
    else if (prior?.value !== value || prior.historical !== historical) days.set(day, null);
  }
  const points = [...days.values()].filter((p) => p !== null).sort((a, b) => a.x - b.x);
  return { points, ambiguous: [...days].filter(([, p]) => !p).map(([day]) => day) };
}

export type RangeMonths = 0 | 1 | 3;
export function inRange(points: Point[], today: string, months: RangeMonths) {
  const last = shift(monthStart(today, 1 - months), -1);
  const start = months ? last.slice(0, 8) + [last.slice(8), today.slice(8)].sort()[0] : '';
  return points.filter((p) => p.day >= start && p.day <= today);
}

export function scale(points: Point[], minimum: number) {
  const values = points.map((p) => p.value);
  const low = Math.min(...values),
    high = Math.max(...values);
  // Four equal intervals, with headroom at both ends. Work in hundredths
  // so that the guides and their labels use the same precision.
  const middle = (low + high) * 50;
  let step = [50, 100, 200, 500, 1000, 2000].find((size) => {
    const first = (Math.round(middle / size) - 2) * size;
    return (
      size * 4 >= minimum * 100 && first > 0 && first < low * 100 && first + 4 * size > high * 100
    );
  });
  let bottom: number;
  if (step) bottom = (Math.round(middle / step) - 2) * step;
  else {
    // No round step fits a very wide range without starting at zero.
    step = Math.ceil(Math.max(minimum / 4, (high - low) / 3) * 100);
    bottom = Math.max(1, Math.round(middle) - 2 * step);
  }
  return Array.from({ length: 5 }, (_, i) => (bottom + i * step) / 100);
}

export function layout(points: Point[], minimum: number) {
  const ticks = scale(points, minimum);
  const duration = points[points.length - 1].x - points[0].x;
  const positions = points.map((p) => ({
    x: duration ? (100 * (p.x - points[0].x)) / duration : 50,
    y: (100 * (ticks[4] - p.value)) / (ticks[4] - ticks[0]),
  }));
  return {
    ticks: ticks.reverse(),
    positions,
    line: positions.map((p) => p.x + ',' + p.y).join(' '),
  };
}

export function nearest(positions: { x: number }[], x: number) {
  return positions.reduce(
    (best, p, i) => (Math.abs(p.x - x) < Math.abs(positions[best].x - x) ? i : best),
    0,
  );
}
