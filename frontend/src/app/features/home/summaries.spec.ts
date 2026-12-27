import { seedWeights } from '../body/weight-testing';
import { treatmentProviders, settle } from '../treatment/treatment-testing';
import { SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { TestBed } from '@angular/core/testing';
import { Measurement, ZoneId } from '../body/measurements';
import { WeightStore } from '../body/weight-store';
import { PlannedDose } from '../treatment/treatment';
import { sampleRecord } from '../treatment/treatment-testing';
import { diaryWeek, measurementSummary, treatmentSummary, weightSummary } from './summaries';

const today = '2027-01-01';
async function weights() {
  TestBed.configureTestingModule({ providers: treatmentProviders() });
  seedWeights(TestBed.inject(SYNC_TRANSPORT) as FakeServer, today, 'UTC');
  const store = TestBed.inject(WeightStore);
  await store.reload();
  return store;
}
function plan(plannedOn: string): PlannedDose {
  return { plannedOn, id: plannedOn, prescriptionId: 'rx', status: 'planned', source: 'manual' };
}

describe('Home treatment', () => {
  it.each([
    ['2027-01-01T09:00Z', 'Europe/Madrid', today, today, 1],
    ['2027-01-01T03:00Z', 'America/New_York', today, '2026-12-31', 2],
    ['2027-03-27T23:10Z', 'Europe/Madrid', '2027-03-29', '2027-03-28', 2],
    ['2027-10-30T22:10Z', 'Europe/Madrid', '2027-11-01', '2027-10-31', 2],
    ['2026-12-30T10:00Z', 'Europe/Madrid', today, '2026-12-30', 3],
  ] as const)(
    'counts local days from %s in %s',
    (administeredAt, administeredTz, end, day, count) => {
      const record = sampleRecord();
      const later = { ...record, administeredAt: end + 'T12:00Z', administeredTz: 'UTC' };
      expect(
        treatmentSummary(end, [], [later, { ...record, administeredAt, administeredTz }]).first,
      ).toEqual({ day, count });
    },
  );
  it.each([
    [today, 0],
    ['2027-01-02', 1],
    ['2027-01-06', 5],
  ] as const)('finds the next open date %s', (day, remaining) => {
    const result = treatmentSummary(today, [plan('2027-02-01'), plan(day)], []);
    expect(result.next).toEqual({ day, remaining });
    expect(result.first).toBeUndefined();
    expect(result.past).toBe(0);
  });
  it('ignores cancelled and recorded plans', () => {
    const record = { ...sampleRecord(), plannedDoseId: today };
    const result = treatmentSummary(
      today,
      [plan(today), { ...plan('2027-01-02'), status: 'cancelled' }],
      [record],
    );
    expect(result.next).toBeUndefined();
  });
  it.each([0, 1, 2])('counts %i past open dates', (n) => {
    const plans = ['2026-12-30', '2026-12-31'].slice(0, n).map(plan);
    const result = treatmentSummary(today, plans, []);
    expect(result.past).toBe(n);
    expect(result.next).toBeUndefined();
  });
});

function measure(zoneId: ZoneId, measuredOn = today, isHistorical = false): Measurement {
  return { id: zoneId + measuredOn, zoneId, measuredOn, isHistorical, valueCm: 50 };
}
describe('Home body summaries', () => {
  it('counts unique regular zones including both month boundaries', () => {
    const rows = [
      measure('neck'),
      measure('neck', '2027-01-02'),
      measure('hip', '2027-01-31'),
      measure('waist', today, true),
      measure('chest', '2026-12-31'),
      measure('leftArm', '2027-02-01'),
    ];
    expect(measurementSummary(today, rows).count).toBe(2);
  });
  it('leaves absent and historical measurements out', () => {
    for (const rows of [[], [measure('hip', today, true)]]) {
      expect(measurementSummary(today, rows)).toMatchObject({
        day: undefined,
        count: 0,
        latest: [],
      });
    }
  });
  it('keeps three zones in body order with independent baselines', () => {
    const result = measurementSummary(today, [
      measure('hip'),
      measure('waist'),
      measure('chest'),
      measure('neck'),
      measure('neck', '2026-12-31'),
      measure('abdomen', '2026-12-31'),
      measure('leftArm', '2027-01-02', true),
    ]);
    expect(result.day).toBe(today);
    expect(result.latest.map((z) => z.id)).toEqual(['neck', 'chest', 'waist']);
    expect(result.more).toBe(1);
    expect(result.latest[0].base?.measuredOn).toBe('2026-12-31');
    expect(result.latest[1].base).toBe(result.latest[1].latest);
  });
  it('uses only first readings and suppresses a comparison with itself', async () => {
    const store = await weights();
    expect(weightSummary([])).toBeUndefined();
    const [base, latest] = store.firsts();
    await store.prepare({ ...latest, isRepeat: true }, latest)!();
    await settle();
    expect(weightSummary(store.firsts())).toEqual({ latest: base, comparison: undefined });
    for (const row of store.rows().filter((r) => !r.isHistorical)) {
      await store.prepare({ ...row, isHistorical: true }, row)!();
      await settle();
    }
    expect(weightSummary(store.firsts())).toBeUndefined();
  });
  it('reports the signed weight change using decimal comma', async () => {
    const rows = (await weights()).firsts();
    expect(weightSummary(rows)).toEqual({
      latest: rows[1],
      comparison: { base: rows[0], delta: '−0,8 kg' },
    });
  });
});

it('ends the seven days with today across a month boundary', () => {
  const days = diaryWeek('2027-02-02', {
    '2027-01-31': { notes: { notes: 'Texto' } },
    '2027-02-02': { energy: { sleepH: 7 }, general: { mood: 3 } },
  });
  expect(days[0].day).toBe('2027-01-27');
  expect(days.map((d) => d.count)).toEqual([0, 0, 0, 0, 1, 0, 2]);
  expect(days[6].day).toBe('2027-02-02');
});
