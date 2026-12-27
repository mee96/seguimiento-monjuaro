import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { treatmentProviders } from '../treatment/treatment-testing';
import { BodyPage } from './body-page';
import { MeasurementStore } from './measurement-store';
import { WeightStore } from './weight-store';
import { draft, Draft, first, groups, ordered, Reading, validate } from './weight';
const zone = 'Europe/Madrid';
const now = new Date('2027-12-01T10:00Z');
const form: Draft = {
  ...draft(zone),
  day: '2027-01-04',
  time: '08:00',
  method: 'bia',
  scale: 'gym',
  weightKg: '72',
  fatPct: '30',
};
function check(change: Partial<Draft>, rows: Reading[] = [], id = 'test') {
  return validate({ ...form, ...change }, rows, zone, now, id);
}
const base = check({}, [], 'base').reading!;
const repeat = check(
  { time: '08:02', weightKg: '72,2', isRepeat: true },
  [base],
  'second',
).reading!;
describe('Weigh-ins', () => {
  for (const separator of [',', '.']) {
    for (const [field, min, max, below, above, tooPrecise] of [
      ['weightKg', '30.00', '250.00', '29.99', '250.01', '72.000'],
      ['fatPct', '3.0', '70.0', '2.9', '70.1', '30.00'],
      ['muscleKg', '0.01', '72.00', '0.00', '72.01', '44.123'],
      ['waterPct', '20.0', '80.0', '19.9', '80.1', '40.12'],
      ['visceralFat', '0.0', '99.0', '-0.1', '99.1', '1.00'],
    ] as const) {
      it(field + ' limits and precision with ' + separator, () => {
        for (const value of [min, max])
          expect(check({ [field]: value.replace('.', separator) }).reading?.[field]).toBe(
            Number(value),
          );
        for (const value of [below, above, tooPrecise])
          expect(check({ [field]: value.replace('.', separator) }).errors[field]).toBeTruthy();
      });
    }
  }
  it('requires explicit choices and excludes hidden estimates without clearing them', () => {
    expect(check({ method: null, scale: null }).errors).toMatchObject({
      method: expect.anything(),
      scale: expect.anything(),
    });
    expect(check({ scale: 'none', fatPct: '' }).errors).toMatchObject({
      scale: expect.anything(),
      fatPct: expect.anything(),
    });
    const d = { ...form, waterPct: '42,0' };
    expect(check({ ...d, method: 'weight_only', scale: 'none' }).reading).toMatchObject({
      fatPct: null,
      waterPct: null,
      deviceId: null,
    });
    expect(check(d).reading?.waterPct).toBe(42);
    expect(check({ notes: 'a'.repeat(2001) }).errors.notes).toBeTruthy();
  });
  it('uses the closest strictly earlier first on the same local day', () => {
    expect(check({ isRepeat: true }, [base]).errors.isRepeat).toBeTruthy();
    expect(check({ isRepeat: true }, []).errors.isRepeat).toBeTruthy();
    const late = check({ time: '23:59' }).reading!;
    expect(
      check({ day: '2027-01-05', time: '00:01', isRepeat: true }, [late]).errors.isRepeat,
    ).toBeTruthy();
    const earlier = check({ time: '07:59' }, [], 'early').reading!;
    const third = check({ time: '08:03', isRepeat: true, weightKg: '71.2' }, [
      base,
      repeat,
    ]).reading!;
    const history = groups([third, repeat, earlier, base], zone);
    expect(history[0].items).toEqual([base, repeat, third]);
    expect(history[0].spread).toBe(1);
    expect(check({ time: '09:00' }, [base, repeat], 'base').errors.day).toBeTruthy();
    expect(check({ isHistorical: true }, [base, repeat], 'base').errors.day).toBeTruthy();
    expect(check({ time: '09:00' }, [earlier, base, repeat], 'base').reading).toBeDefined();
  });
  it('recalculates the baseline after edits and ignores historical and repeat readings', () => {
    const later = check({ day: '2027-02-01' }, [], 'later').reading!;
    const historical = [
      check({ day: '2027-01-01', isHistorical: true }).reading!,
      check({ day: '2027-03-01', isHistorical: true }).reading!,
    ];
    expect(ordered([...historical, repeat, later, base]).filter(first)).toEqual([base, later]);
    const moved = check({ day: '2027-03-02' }, [base, later], 'base').reading!;
    expect(ordered([...historical, moved, later]).filter(first)[0]).toBe(later);
    expect(groups([], zone)).toEqual([]);
    expect(ordered<Reading>([]).filter(first)[0]).toBeUndefined();
  });
  it('rejects gaps and future times and preserves both Madrid occurrences', () => {
    expect(check({ day: '2027-03-28', time: '02:30' }).errors.time).toBeTruthy();
    expect(check({ day: '2027-12-02' }).errors.time).toBeTruthy();
    const fold = { day: '2027-10-31', time: '02:30' };
    expect(check(fold).errors.occurrence).toBeTruthy();
    for (const occurrence of [0, 1]) {
      const r = check({ ...fold, occurrence }).reading!;
      expect(r.measuredAt).toBe('2027-10-31T0' + occurrence + ':30:00.000Z');
      expect(draft(zone, r).occurrence).toBe(occurrence);
    }
  });
});

it('renders an empty history without a zero or a latest weight', async () => {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: MeasurementStore, useValue: { rows: () => [] } },
      ...treatmentProviders(),
    ],
  });
  await TestBed.inject(WeightStore).reload();
  const fixture = TestBed.createComponent(BodyPage);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  expect(root.textContent).toContain('Todavía no hay pesajes.');
  expect(root.textContent).not.toContain('0');
  expect(root.querySelector('.purple')).toBeNull();
});
