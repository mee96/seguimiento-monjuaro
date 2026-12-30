import { TestBed } from '@angular/core/testing';
import { treatmentProviders, settle } from '../treatment/treatment-testing';
import { SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { seedMeasurements } from './measurement-testing';
import { NOW, ZONE } from '../../shared/clock';
import { shift } from '../../shared/dates';
import { MeasurementStore } from './measurement-store';
import { check, change, summaries } from './measurements';

const today = '2027-01-02';
async function setup() {
  TestBed.configureTestingModule({ providers: treatmentProviders() });
  const store = TestBed.inject(MeasurementStore);
  seedMeasurements(TestBed.inject(SYNC_TRANSPORT) as FakeServer, store.today());
  await store.reload();
  return store;
}
describe('Tape measurements', () => {
  it.each([
    ['10', 10],
    ['10,0', 10],
    ['200.0', 200],
    ['200', 200],
    ['79,5', 79.5],
    ['79.5', 79.5],
  ] as const)('accepts %s alone', (raw, valueCm) => {
    expect(check(today, today, { neck: { raw } }, [], false).changes).toEqual([
      { zoneId: 'neck', valueCm, measuredOn: today, isHistorical: false },
    ]);
  });
  it.each(['9,9', '200.1', '10,00', '79.50', '1e2', '-10', '10.'])(
    'rejects %s without partially applying other zones',
    (raw) => {
      const result = check(today, today, { leftArm: { raw }, rightArm: { raw: '28' } }, [], false);
      expect(result.errors.leftArm).toBeTruthy();
      expect(result.changes).toEqual([]);
    },
  );
  it('keeps the two sides separate and ignores untouched rows', async () => {
    const store = await setup();
    const before = store.rows();
    const day = before.find((r) => r.zoneId === 'hip')!.measuredOn;
    const result = check(
      day,
      store.today(),
      { leftArm: { raw: '28' }, rightArm: { raw: '28,5' } },
      before,
      true,
    );
    await store.prepare(result.changes)();
    await settle();
    expect(store.rows().slice(0, before.length)).toEqual(before);
    expect(store.rows().slice(before.length)).toMatchObject([
      { zoneId: 'leftArm', valueCm: 28, isHistorical: true },
      { zoneId: 'rightArm', valueCm: 28.5, isHistorical: true },
    ]);
  });
  it('recomputes independent baselines after corrections and excludes earlier and later historical data', async () => {
    const store = await setup();
    const rows = () => summaries(store.rows());
    const [neck, chest, waist, , , left] = rows();
    expect(neck.history).toEqual([]);
    expect(chest.base).toBeUndefined();
    expect(chest.latest).toBeUndefined();
    expect(chest.history).toHaveLength(1);
    expect(waist.base?.valueCm).toBe(80);
    expect(left.base?.measuredOn).not.toBe(waist.base?.measuredOn);
    expect(change(waist.latest!, waist.base!)).toBe('−0,5 cm');
    await store.prepare(
      check(store.today(), store.today(), { waist: { raw: '81' } }, store.rows(), true).changes,
    )();
    await settle();
    const base = waist.base!;
    await store.prepare(
      check(
        base.measuredOn,
        store.today(),
        { waist: { raw: '80.1', correction: base } },
        store.rows(),
        true,
      ).changes,
      { waist: { raw: '80.1', correction: base } },
    )();
    await settle();
    expect(rows()[2].base).toEqual({ ...base, valueCm: 80.1 });
    expect(rows()[2].latest).toEqual(waist.latest);
    expect(rows()[2].history.map((r) => r.valueCm)).toEqual([81, 79.5, 80.1, 81]);
  });
  it('uses the device calendar across local midnight', () => {
    let now = new Date('2027-01-01T22:59:59Z');
    TestBed.configureTestingModule({
      providers: [
        ...treatmentProviders(),
        { provide: NOW, useValue: () => now },
        { provide: ZONE, useValue: () => 'Europe/Madrid' },
      ],
    });
    const store = TestBed.inject(MeasurementStore);
    const validate = (day: string) => check(day, store.today(), { neck: { raw: '10' } }, [], false);
    expect(validate(shift(today, -1)).changes).toHaveLength(1);
    expect(validate(today).errors.day).toBe('El día no puede ser posterior a hoy.');
    now = new Date('2027-01-01T23:00:01Z');
    expect(validate(today).changes).toHaveLength(1);
    expect(validate(shift(today, 1)).errors.day).toBeTruthy();
  });
});
