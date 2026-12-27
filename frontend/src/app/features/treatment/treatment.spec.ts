import { treatmentProviders, loaded, settle } from './treatment-testing';
import { TestBed } from '@angular/core/testing';
import { instants, local, shift } from './dates';
import {
  calendarDay,
  doseValue,
  Draft,
  history,
  nearest,
  openDates,
  PlannedDose,
  validate,
} from './treatment';
import { NOW, ZONE } from './treatment-store';

const madrid = 'Europe/Madrid';
const fixed = new Date('2027-12-01T10:00:00Z');
const draft: Draft = {
  day: '2027-12-01',
  time: '11:00',
  occurrence: null,
  plannedDoseId: null,
  dose: '1',
  site: 'arm',
  side: 'left',
  doseNote: '',
  notes: '',
};
function check(fields: Partial<Draft>, zone = madrid) {
  return validate({ ...draft, ...fields }, zone, fixed, 1, []);
}

describe('Injection fields', () => {
  it('requires day, time, site and side independently', () => {
    expect(Object.keys(check({ day: '', time: '', site: null, side: null }).errors)).toEqual([
      'day',
      'time',
      'site',
      'side',
    ]);
    expect(check({}).errors).toEqual({});
    expect(check({ plannedDoseId: 'covered' }).errors.plannedDoseId).toBeTruthy();
  });
  it.each(['', '0', '0,00', '-1', '1e2', '1.001', '1000', '999,999', '1,2.3', '  '])(
    'rejects invalid dose %s',
    (value) => {
      expect(doseValue(value)).toBeNull();
      expect(check({ dose: value }).errors.dose).toBeTruthy();
    },
  );
  it.each([
    ['0,01', 0.01],
    ['999.99', 999.99],
    ['999,99', 999.99],
    ['1.00', 1],
  ])('accepts %s', (value, expected) => expect(doseValue(value)).toBe(expected));
  it('requires a nonblank reason only for a change and checks both text limits', () => {
    expect(check({ dose: '1,00' }).errors).toEqual({});
    expect(check({ dose: '2', doseNote: '  ' }).errors.doseNote).toBeTruthy();
    const text = 'a'.repeat(2000);
    expect(check({ dose: '2', doseNote: text, notes: text }).errors).toEqual({});
    expect(
      Object.keys(check({ dose: '2', doseNote: text + 'x', notes: text + 'x' }).errors),
    ).toEqual(['doseNote', 'notes']);
  });
  it('chooses the earlier date in a tie regardless of order', () => {
    const plans: PlannedDose[] = ['2027-01-03', '2027-01-01'].map((day) => ({
      plannedOn: day,
      id: day,
      prescriptionId: 'rx',
      source: 'manual',
      status: 'planned',
    }));
    expect(nearest('2027-01-02', plans)).toBe('2027-01-01');
    expect(nearest('2027-01-04', plans)).toBe('2027-01-03');
    expect(nearest('', plans)).toBeNull();
    expect(nearest('2027-01-02', [])).toBeNull();
  });
});
describe('Civil dates and real instants', () => {
  it.each([
    [madrid, '2027-03-28', '2027-10-31', '02:30', '2027-10-31T00:30Z', '2027-10-31T01:30Z'],
    [
      'America/New_York',
      '2027-03-14',
      '2027-11-07',
      '01:30',
      '2027-11-07T05:30Z',
      '2027-11-07T06:30Z',
    ],
  ])('handles both transitions in %s', (zone, gap, fold, time, first, second) => {
    expect(check({ day: gap, time: '02:30' }, zone).errors.time).toBe(
      'Esa hora no existe ese día por el cambio de hora.',
    );
    expect(check({ day: fold, time }, zone).errors.occurrence).toBeTruthy();
    for (const [occurrence, iso] of [first, second].entries()) {
      const result = check({ day: fold, time, occurrence }, zone);
      expect(result.errors).toEqual({});
      expect(result.moment).toBe(Date.parse(iso));
      expect(local(new Date(result.moment), zone)).toEqual({ day: fold, time });
    }
    expect(shift(shift(gap, 1), -1)).toBe(gap);
  });
  it.each([
    [madrid, '11:05', '11:06'],
    ['America/New_York', '05:05', '05:06'],
  ])('allows at most five minutes ahead in %s', (zone, limit, later) => {
    expect(check({ time: limit }, zone).errors).toEqual({});
    expect(check({ time: later }, zone).errors.time).toBe('Esa hora todavía no ha llegado.');
  });
  it('keeps the original calendar day in the recorded zone', () => {
    const [utc] = instants('2027-01-01', '00:15', madrid);
    expect(new Date(utc).toISOString()).toBe('2026-12-31T23:15:00.000Z');
    expect(local(new Date(utc), madrid).day).toBe('2027-01-01');
  });
});
describe('Treatment examples', () => {
  function setup() {
    TestBed.configureTestingModule({
      providers: [
        ...treatmentProviders(),
        { provide: NOW, useValue: () => fixed },
        { provide: ZONE, useValue: () => madrid },
      ],
    });
    return loaded();
  }
  it('marks actual, past, planned, today and combined days, leaving covered dates blank', async () => {
    const store = await setup();
    const today = store.today();
    const cell = (delta: number) => calendarDay(shift(today, delta), today, store.items());
    expect(cell(-23)).toMatchObject({ filled: true, mark: '✓', enabled: true });
    expect(cell(-16)).toMatchObject({ enabled: false, mark: '' });
    expect(cell(-15).name).toContain('inyección administrada');
    expect(store.items().find((i) => i.day === cell(-15).day)?.offset).toBe(
      'Un día después de la prevista',
    );
    expect(cell(-9).enabled).toBe(false);
    expect(cell(-2)).toMatchObject({ border: 'dashed', mark: '?' });
    expect(cell(-2).name).toContain('prevista sin registrar');
    expect(cell(5)).toMatchObject({ border: 'solid', mark: '•' });
    expect(cell(5).name).toContain('inyección prevista');
    expect(cell(0).today).toBe(true);
    const plans = [...store.plans, { ...store.plans[3], id: 'extra', plannedOn: today }];
    const records = [
      ...store.records(),
      { ...store.records()[2], id: 'other', administeredAt: fixed.toISOString() },
    ];
    expect(calendarDay(today, today, history(plans, records))).toMatchObject({
      mark: '✓•',
      filled: true,
      border: 'solid',
      name: '1 de diciembre, inyección administrada, inyección prevista, hoy',
    });
  });
  it('excludes cancelled and covered dates and preserves the prescription snapshot on edit', async () => {
    const store = await setup();
    const plans = structuredClone(store.plans);
    const [first, late] = store.records();
    expect(openDates(plans, store.records()).map((p) => p.id)).toEqual([
      'p3',
      'p4',
      'p5',
      'p6',
      'p7',
      'p8',
    ]);
    expect(openDates(plans, store.records(), late.id)[0].id).toBe(late.plannedDoseId);
    await store.injection(
      {
        ...first,
        prescribedDoseMg: 3,
        doseMg: 2,
        doseNote: 'Ejemplo',
        administeredAt: fixed.toISOString(),
      },
      first,
    )!();
    await settle();
    expect(store.records()[0].prescribedDoseMg).toBe(1);
    expect(store.records()).toHaveLength(3);
    expect(store.plans).toEqual(plans);
    expect(store.items().filter((i) => i.record)[0].record?.id).toBe(first.id);
  });
});
