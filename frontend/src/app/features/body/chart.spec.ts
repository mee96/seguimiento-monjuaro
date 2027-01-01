import { daily, inRange, layout, nearest, scale, weighIns } from './chart';
import { local } from '../../shared/dates';

const madrid = 'Europe/Madrid';
function reading(measuredAt: string, weightKg = 83, isRepeat = false, isHistorical = false) {
  return { measuredAt, weightKg, isRepeat, isHistorical };
}
function points(...values: number[]) {
  return values.map((value, x) => ({ value, x, historical: false, day: '2027-01-01' }));
}
it('covers equal, single, close and distant readings without starting at zero', () => {
  for (const values of [[82], [81, 81], [80.01, 80.02], [30, 250], [10, 200]]) {
    for (const min of [2, 4]) {
      const ticks = scale(points(...values), min);
      expect(ticks[0]).toBeGreaterThan(0);
      expect(ticks[0]).toBeLessThan(Math.min(...values));
      expect(ticks[4]).toBeGreaterThan(Math.max(...values));
      expect(ticks[4] - ticks[0]).toBeGreaterThanOrEqual(min);
    }
  }
  expect(scale(points(81.1), 2)).toEqual([80, 80.5, 81, 81.5, 82]);
  expect(scale(points(81.25), 2)).toEqual([80.5, 81, 81.5, 82, 82.5]);
  expect(scale(points(101.1, 96.4), 4)).toEqual([94, 96, 98, 100, 102]);
  expect(layout(points(81), 2).positions).toEqual([{ x: 50, y: 50 }]);
});
it('orders first readings by instant, including history and two on the same day', () => {
  const rows = weighIns(
    [
      reading('2027-03-28T01:30Z', 82),
      reading('2027-03-28T00:31Z', 81, true),
      reading('2027-03-28T00:30Z', 80),
      reading('2027-03-27T23:15Z', 79, false, true),
    ],
    madrid,
  );
  expect(rows.map((p) => [p.time, p.value, p.historical])).toEqual([
    ['00:15', 79, true],
    ['01:30', 80, false],
    ['03:30', 82, false],
  ]);
  expect(rows[2].x - rows[1].x).toBe(3600000);
  expect(inRange(rows, '2027-04-28', 1)).toEqual(rows);
  expect(inRange(rows, '2027-04-29', 1)).toEqual([]);
});
it('includes the clamped first day and today in Madrid, excluding adjacent days', () => {
  const today = local(new Date('2027-03-30T22:01Z'), madrid).day;
  const rows = weighIns(
    ['2027-02-27T22:59Z', '2027-02-27T23:00Z', '2027-03-31T21:59Z', '2027-03-31T22:00Z'].map((s) =>
      reading(s),
    ),
    madrid,
  );
  expect(inRange(rows, today, 1)).toEqual(rows.slice(1, 3));
  expect(inRange(rows, '2027-05-31', 3)).toEqual(rows.slice(1));
  expect(inRange(rows, today, 0)).toEqual(rows.slice(0, 3));
});
it('keeps the repeated Madrid hour as two separate instants', () => {
  const rows = weighIns([reading('2027-10-31T01:30Z'), reading('2027-10-31T00:30Z')], madrid);
  expect(rows.map((p) => p.time)).toEqual(['02:30', '02:30']);
  expect(rows[1].x - rows[0].x).toBe(3600000);
  expect(inRange(rows, '2027-11-30', 1)).toEqual(rows);
});
it('uses calendar distance across clock changes, picks nearest and leaves conflicts in history', () => {
  const values = ['2027-03-31', '2027-03-27', '2027-03-28'].map((measuredOn, id) => ({
    measuredOn,
    id: String(id),
    valueCm: 90 + id,
    zoneId: 'waist' as const,
    isHistorical: id === 1,
  }));
  const data = daily([...values, values[0]]);
  expect(data.points[0].historical).toBe(true);
  const { positions } = layout(data.points, 4);
  expect(positions.map((p) => p.x)).toEqual([0, 25, 100]);
  expect([-1, 12, 13, 62, 63, 105].map((x) => nearest(positions, x))).toEqual([0, 0, 1, 1, 2, 2]);
  const conflict = daily([...values, { ...values[0], valueCm: 99 }]);
  expect(conflict.ambiguous).toEqual(['2027-03-31']);
  expect(conflict.points).toHaveLength(2);
});
