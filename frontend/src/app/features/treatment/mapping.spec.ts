import { administration, changed, plannedDose, prescription } from './mapping';
import { samplePrescription, sampleRecord } from './treatment-testing';

const base = '2027-12-01';
const metadata = { user_id: 'owner', version: 3, created_at: '', updated_at: '', last_op_id: 'op' };
it('maps prescriptions and optional text without sending metadata', () => {
  const row = {
    id: 'sample',
    medication: 'Medicamento de ejemplo',
    dose_mg: 1.25,
    interval_days: 7,
    starts_on: '2027-11-08',
    ends_on: null,
    prescribed_by: null,
    notes: null,
  };
  const rx = prescription.read({ ...row, ...metadata, dose_mg: '1.25' });
  expect(rx).toEqual({ ...samplePrescription(base), doseMg: 1.25 });
  expect(prescription.write(rx)).toEqual(row);
});
it('maps planned dates with optional notes', () => {
  const row = {
    id: 'p0',
    prescription_id: 'sample',
    planned_on: base,
    status: 'planned',
    source: 'manual',
    notes: null,
  };
  const plan = plannedDose.read({ ...row, ...metadata });
  expect(plan).toEqual({
    id: 'p0',
    prescriptionId: 'sample',
    plannedOn: base,
    status: 'planned',
    source: 'manual',
    notes: '',
  });
  expect(plannedDose.write(plan)).toEqual(row);
});
it('normalizes server instants and writes only changed fields', () => {
  const record = sampleRecord();
  const row = {
    id: record.id,
    prescription_id: 'sample',
    planned_dose_id: 'p0',
    administered_at: '2027-11-08T09:10:00.000Z',
    administered_tz: 'UTC',
    dose_mg: 1,
    prescribed_dose_mg: 1,
    site: 'abdomen',
    side: 'left',
    dose_note: null,
    notes: null,
  };
  expect(administration.write(record)).toEqual(row);
  for (const instant of ['2027-11-08T09:10:00+00:00', '2027-11-08T10:10:00.000000+01:00']) {
    expect(
      administration.read({
        ...row,
        ...metadata,
        administered_at: instant,
        prescribed_dose_mg: '1.00',
      }),
    ).toEqual(record);
  }
  expect(changed(row, { ...row, notes: 'Ejemplo', prescribed_dose_mg: 2 })).toEqual({
    notes: 'Ejemplo',
  });
  expect(changed(row, { ...row, prescription_id: 'next', prescribed_dose_mg: 2 })).toEqual({
    prescription_id: 'next',
    prescribed_dose_mg: 2,
  });
});
