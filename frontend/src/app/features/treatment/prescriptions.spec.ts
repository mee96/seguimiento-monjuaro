import { treatmentProviders, loaded, settle } from './treatment-testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { shift } from './dates';
import { TreatmentPage } from './treatment-page';
import { Injection } from './injection';
import { PlannedDates } from './planned-dates';
import { PrescriptionForm } from './prescription';
import {
  generateDates,
  PrescriptionFields,
  proposeDates,
  validatePrescription,
} from './prescriptions';
import { NOW, ZONE } from './treatment-store';

const today = '2027-12-01';
const fields: PrescriptionFields = {
  medication: 'Medicamento de ejemplo',
  doseMg: '1',
  intervalDays: '7',
  startsOn: today,
  endsOn: '',
  prescribedBy: '',
  notes: '',
};
const rx = { ...fields, id: 'example', doseMg: 1, intervalDays: 7, endsOn: null };
const check = (patch: Partial<PrescriptionFields>) =>
  validatePrescription({ ...fields, ...patch }, [], { mode: 'create' });

describe('Prescription fields', () => {
  it('accepts inclusive limits and a one-day range', () => {
    expect(check({ medication: 'M', doseMg: '0,01', intervalDays: '1', endsOn: today })).toEqual(
      {},
    );
    expect(
      check({
        medication: 'M'.repeat(120),
        doseMg: '999,99',
        intervalDays: '31',
        prescribedBy: 'P'.repeat(120),
        notes: 'N'.repeat(2000),
      }),
    ).toEqual({});
  });
  it('rejects empty, malformed and out-of-range values', () => {
    const invalid = {
      medication: ['', '  ', 'M'.repeat(121)],
      doseMg: ['', '0', '-1', '1,001', '1000', '1e2'],
      intervalDays: ['', '0', '32', '1.1', '-1'],
      startsOn: ['', '2027-02-29', '2027-13-01'],
      endsOn: ['2027-11-31', '2027-11-30'],
      prescribedBy: ['P'.repeat(121)],
      notes: ['N'.repeat(2001)],
    };
    for (const [key, values] of Object.entries(invalid))
      for (const value of values) expect(check({ [key]: value })).toHaveProperty(key);
  });
  it('rejects shared endpoints, enclosing ranges and open ends', () => {
    const closed = { ...rx, endsOn: '2027-12-10' };
    for (const [startsOn, endsOn] of [
      ['2027-11-30', today],
      ['2027-12-10', ''],
      ['2027-11-01', '2028-01-01'],
      ['2027-11-01', ''],
    ])
      expect(
        validatePrescription({ ...fields, startsOn, endsOn }, [closed], { mode: 'create' })
          .startsOn,
      ).toBe('Ya hay una pauta en esas fechas.');
    expect(
      validatePrescription({ ...fields, startsOn: '2027-12-11' }, [closed], { mode: 'create' }),
    ).toEqual({});
    expect(
      validatePrescription({ ...fields, startsOn: '2028-01-01' }, [rx], { mode: 'create' })
        .startsOn,
    ).toBeTruthy();
    expect(validatePrescription(fields, [rx], { mode: 'replace', previous: rx }).startsOn).toBe(
      'La nueva pauta debe empezar después que la anterior.',
    );
  });
});

describe('Calendar generation', () => {
  it('uses the interval, checks both bounds and refuses to truncate', () => {
    const last = shift(today, 59 * 7);
    const closed = { ...rx, endsOn: last };
    const { days } = generateDates(closed, today, last);
    expect(days).toHaveLength(60);
    expect(days[1]).toBe('2027-12-08');
    expect(days[59]).toBe(last);
    expect(generateDates(rx, today, shift(last, 7)).errors.last).toBeTruthy();
    expect(generateDates(closed, shift(today, -1), today).errors.first).toBeTruthy();
    expect(generateDates(closed, today, shift(last, 1)).errors.last).toBeTruthy();
    expect(generateDates(rx, last, today).errors.last).toBeTruthy();
    expect(generateDates(rx, today, today).days).toEqual([today]);
  });
  it.each([
    ['2027-03-27', '2027-03-28', '2027-03-29'],
    ['2027-10-30', '2027-10-31', '2027-11-01'],
    ['2027-12-31', '2028-01-01', '2028-01-02'],
    ['2028-02-28', '2028-02-29', '2028-03-01'],
  ])('keeps local calendar days from %s', (first, middle, last) => {
    expect(generateDates({ ...rx, startsOn: first, intervalDays: 1 }, first, last).days).toEqual([
      first,
      middle,
      last,
    ]);
  });
  it('proposes twelve dates from the start of the prescription, without recorded days', () => {
    const at = (day: string, recorded: string[] = [], endsOn: string | null = null) =>
      proposeDates({ ...rx, endsOn }, day, recorded);
    expect(at(today)).toEqual({ first: today, last: shift(today, 77) });
    // The recorded day does not move the calendar: it only leaves that date out.
    expect(at(today, [today])?.first).toBe(shift(today, 7));
    expect(at(shift(today, 1), [shift(today, 1)])?.first).toBe(shift(today, 7));
    expect(at(shift(today, -3))?.first).toBe(today);
    expect(at(today, [], shift(today, 20))).toEqual({ first: today, last: shift(today, 20) });
    expect(at(shift(today, 1), [], shift(today, 6))).toBeNull();
  });
});

function setup(info?: unknown) {
  TestBed.configureTestingModule({
    providers: [
      ...treatmentProviders(),
      { provide: NOW, useValue: () => new Date(today + 'T12:00Z') },
      { provide: ZONE, useValue: () => 'Europe/Madrid' },

      {
        provide: Router,
        useValue: { currentNavigation: () => ({ extras: { info } }), navigateByUrl: vi.fn() },
      },
    ],
  });
  return loaded();
}

async function applyPrescription(
  store: Awaited<ReturnType<typeof loaded>>,
  ...args: Parameters<typeof store.preparePrescription>
) {
  const { errors, save } = store.preparePrescription(...args);
  await save?.();
  await settle();
  return errors;
}
describe('Prescription changes', () => {
  it.each(['cancel', 'keep'] as const)(
    'requires an explicit choice to %s open dates only',
    async (decision) => {
      const store = await setup();
      const records = structuredClone(store.records());
      const before = structuredClone(store.plans);
      const previous = store.prescriptions()[0];
      const change = { mode: 'replace', previous } as const;
      const next = { ...fields, startsOn: shift(today, -20) };
      expect((await applyPrescription(store, next, change)).decision).toBeTruthy();
      expect(store.plans).toEqual(before);
      expect(store.prescriptions()).toEqual([previous]);
      expect(await applyPrescription(store, next, change, decision)).toEqual({});
      expect(store.prescriptions()[0].endsOn).toBe(shift(today, -21));
      expect(store.plans).toEqual(
        before.map((p, i) => (i >= 3 && decision === 'cancel' ? { ...p, status: 'cancelled' } : p)),
      );
      expect(store.records()).toEqual(records);
    },
  );
  it('can correct or replace with no remaining dates, preserving snapshots', async () => {
    const store = await setup();
    const records = structuredClone(store.records());
    const previous = store.prescriptions()[0];
    expect(
      await applyPrescription(
        store,
        { ...fields, doseMg: '1,01', startsOn: previous.startsOn },
        { mode: 'edit', previous },
      ),
    ).toEqual({});
    expect(
      await applyPrescription(
        store,
        { ...fields, startsOn: shift(today, 34) },
        { mode: 'replace', previous: store.prescriptions()[0] },
      ),
    ).toEqual({});
    expect(store.records()).toEqual(records);
    expect(store.forDay(shift(today, 33))?.doseMg).toBe(1.01);
    expect(store.forDay(shift(today, 34))?.doseMg).toBe(1);
  });
  it('blocks duplicate, cancelled and out-of-range dates even when added by hand', async () => {
    const store = await setup();
    const previous = store.prescriptions()[0];
    for (const day of [store.plans[2].plannedOn, store.plans[3].plannedOn, shift(today, -24)])
      expect(store.addDates(previous, [day], 'manual')).toBeUndefined();
    const add = store.addDates(previous, [today], 'manual');
    expect(add).toBeDefined();
    await add!();
    await settle();
    const added = store.plans.find((p) => p.plannedOn === today)!;
    expect(added.source).toBe('manual');
    await store.toggle(added)!();
    await settle();
    expect(store.plans[4].status).toBe('cancelled');
    await store.toggle(store.plans[4])!();
    await settle();
    expect(store.plans[4].status).toBe('planned');
  });
});

function render<T>(component: new () => T) {
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const change = (selector: string, value: string) => {
    const input = root.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'));
    fixture.detectChanges();
  };
  const click = (selector: string) => {
    root.querySelector<HTMLElement>(selector)!.click();
    fixture.detectChanges();
  };
  return { root, change, click, fixture };
}

describe('Treatment forms', async () => {
  it('keeps the gap after an already closed prescription in the preview and on submission', async () => {
    const store = await setup({ mode: 'replace', id: 'sample' });
    const previous = store.prescriptions()[0];
    await applyPrescription(
      store,
      { ...fields, startsOn: previous.startsOn, endsOn: '2027-12-28' },
      { mode: 'edit', previous },
    );
    const { root, change, click } = render(PrescriptionForm);
    change('input', fields.medication);
    change('[inputmode=decimal]', fields.doseMg);
    change('[inputmode=numeric]', fields.intervalDays);
    change('[type=date]', '2028-01-01');
    expect(root.textContent).toContain('La pauta anterior ya termina el 28 de diciembre.');
    expect(root.querySelector('[type=radio]')).toBeNull();
    click('[type=submit]');
    await settle();
    expect(store.forDay('2027-12-28')?.endsOn).toBe('2027-12-28');
    expect(store.forDay('2027-12-29')).toBeUndefined();
    expect(store.forDay('2027-12-31')).toBeUndefined();
    expect(store.forDay('2028-01-01')?.startsOn).toBe('2028-01-01');
  });
  it('only suggests open dates of the current prescription and allows an explicit older one', async () => {
    const store = await setup();
    await applyPrescription(
      store,
      { ...fields, doseMg: '1,01' },
      { mode: 'replace', previous: store.prescriptions()[0] },
      'keep',
    );
    const { root, click, change } = render(Injection);
    click('app-moment .time button');
    const plan = root.querySelector<HTMLSelectElement>('#plan')!;
    expect(plan.value).toBe('');
    expect(plan.selectedOptions[0].text.trim()).toBe('Sin fecha prevista');
    expect(root.textContent).toContain('La de tu pauta · 1,01 mg');
    change('#plan', 'p3');
    expect(plan.value).toBe('p3');
    expect(root.textContent).toContain('La de tu pauta · 1 mg');
    click('section:nth-child(2) .choices button');
    click('section:nth-child(2) .choices:last-of-type button');
    click('[type=submit]');
    await settle();
    expect(store.records().at(-1)).toMatchObject({
      prescriptionId: 'sample',
      plannedDoseId: 'p3',
      doseMg: 1,
      prescribedDoseMg: 1,
    });
  });
  it('retains the recorded dose when moving an injection to another planned date', async () => {
    const info = { edit: '' };
    const store = await setup(info);
    info.edit = store.records()[0].id;
    await applyPrescription(
      store,
      { ...fields, doseMg: '1,01' },
      { mode: 'replace', previous: store.prescriptions()[0] },
      'keep',
    );
    const current = store.prescriptions()[1];
    await store.addDates(current, [today], 'manual')!();
    await settle();
    const plannedDoseId = store.plans.find((p) => p.plannedOn === today)!.id;
    const { root, change, click } = render(Injection);
    change('#plan', plannedDoseId);
    expect(root.textContent).toContain('La de tu pauta · 1,01 mg');
    expect(root.querySelector<HTMLInputElement>('[inputmode=decimal]')?.value).toBe('1');
    click('[type=submit]');
    await settle();
    expect(root.textContent).toContain('Indica el motivo del cambio.');
    expect(store.records()[0].plannedDoseId).toBe('p0');
    change('textarea:not(#notes)', 'Ejemplo');
    click('[type=submit]');
    await settle();
    expect(store.records()[0]).toMatchObject({
      plannedDoseId,
      prescriptionId: current.id,
      doseMg: 1,
      prescribedDoseMg: 1.01,
      doseNote: 'Ejemplo',
    });
  });
  it('shows past and future ranges and offers creation only without a current or future prescription', async () => {
    const store = await setup();
    const previous = store.prescriptions()[0];
    await applyPrescription(
      store,
      { ...fields, startsOn: previous.startsOn, endsOn: shift(today, -1) },
      { mode: 'edit', previous },
    );
    const { root, fixture } = render(TreatmentPage);
    expect(root.textContent).toContain('Pautas anteriores');
    expect(root.textContent).toContain('No hay ninguna pauta vigente.');
    expect(root.textContent).not.toContain('Todavía no hay ninguna pauta.');
    expect(root.textContent).toContain('Crear pauta');
    await applyPrescription(store, { ...fields, startsOn: shift(today, 1) }, { mode: 'create' });
    fixture.detectChanges();
    expect(root.textContent).toContain('Próxima pauta');
    expect(root.textContent).not.toContain('Crear pauta');
  });
  it('keeps the original prescription when editing notes and switches on a new real day', async () => {
    const info = { edit: '' };
    const store = await setup(info);
    info.edit = store.records()[2].id;
    await applyPrescription(
      store,
      { ...fields, startsOn: shift(today, -10), doseMg: '1,01' },
      { mode: 'replace', previous: store.prescriptions()[0] },
      'keep',
    );
    const { root, click, change } = render(Injection);
    change('#notes', 'Ejemplo');
    expect(root.textContent).toContain('La de tu pauta · 1 mg');
    click('app-moment .time button');
    expect(root.textContent).toContain('La de tu pauta · 1,01 mg');
    click('[type=submit]');
    await settle();
    expect(root.querySelector<HTMLInputElement>('[inputmode=decimal]')?.value).toBe('1');
    expect(root.textContent).toContain('Indica el motivo del cambio.');
    expect(store.records()[2].prescriptionId).toBe('sample');
    change('textarea:not(#notes)', 'Ejemplo');
    click('[type=submit]');
    await settle();
    expect(store.records()[2]).toMatchObject({
      doseMg: 1,
      doseNote: 'Ejemplo',
      prescriptionId: store.prescriptions()[1].id,
      prescribedDoseMg: 1.01,
      notes: 'Ejemplo',
    });
  });
  it('resets the choice if a different start changes the affected dates', async () => {
    const store = await setup({ mode: 'replace', id: 'sample' });
    const { root, click, change } = render(PrescriptionForm);
    change('[type=date]', today);
    expect(root.textContent).toContain('La pauta anterior terminará el 30 de noviembre.');
    expect(root.querySelector('input:checked')).toBeNull();
    click('input[type=radio]');
    expect(root.querySelector('input:checked')).toBeTruthy();
    change('[type=date]', shift(today, 6));
    expect(root.querySelector('input:checked')).toBeNull();
    expect(store.prescriptions()).toHaveLength(1);
  });
  it('starts blank, focuses the first error and preserves notes', async () => {
    await setup();
    const { root, change, click, fixture } = render(PrescriptionForm);
    expect([...root.querySelectorAll('input')].every((i) => !i.value)).toBe(true);
    change('textarea', 'Ejemplo');
    click('[type=submit]');
    await settle();
    await fixture.whenStable();
    expect(root.querySelectorAll('[role=alert]')).toHaveLength(4);
    expect(document.activeElement).toBe(root.querySelector('input'));
    expect(root.querySelector('textarea')?.value).toBe('Ejemplo');
  });
  it('reviews existing and cancelled dates, invalidates the review and adds only checked dates', async () => {
    const store = await setup();
    const { root, change, click } = render(PlannedDates);
    const first = '#generated label:nth-of-type(2) input';
    const last = '#generated label:nth-of-type(3) input';
    change('#generated select', 'sample');
    change(first, shift(today, -9));
    change(last, shift(today, 47));
    click('#generated [type=submit]');
    expect(root.querySelectorAll('input:disabled')).toHaveLength(7);
    expect(root.querySelector('#generated')?.textContent).toContain('Cancelada');
    expect(root.querySelector('#generated')?.textContent).toContain('Ya prevista');
    expect(store.plans).toHaveLength(9);
    change(last, shift(today, 48));
    expect(root.querySelector('[type=checkbox]')).toBeNull();
    click('#generated [type=submit]');
    click('input:checked');
    expect(root.querySelector('#generated button[type=button]')?.textContent).toContain('1 fecha');
    click('input:checked');
    expect(root.querySelector<HTMLButtonElement>('#generated button[type=button]')?.disabled).toBe(
      true,
    );
    click('#generated label:last-of-type input');
    click('#generated button[type=button]');
    await settle();
    expect(store.plans).toHaveLength(10);
    expect(store.plans.at(-1)).toMatchObject({ plannedOn: shift(today, 47), source: 'generated' });
  });
  it('keeps the previous prescription for a late injection and never changes plans', async () => {
    const store = await setup({ plan: 'p3' });
    await applyPrescription(
      store,
      { ...fields, doseMg: '1,01' },
      { mode: 'replace', previous: store.prescriptions()[0] },
      'keep',
    );
    const plans = structuredClone(store.plans);
    const { root, click } = render(Injection);
    click('app-moment .time button');
    expect(root.textContent).toContain('La de tu pauta · 1 mg');
    click('section:nth-child(2) .choices button');
    click('section:nth-child(2) .choices:last-of-type button');
    click('[type=submit]');
    await settle();
    expect(store.records().at(-1)).toMatchObject({
      plannedDoseId: 'p3',
      prescriptionId: 'sample',
      prescribedDoseMg: 1,
    });
    expect(store.toggle(store.plans[3])).toBeUndefined();
    expect(store.plans).toEqual(plans);
  });
  it('uses the real day without a plan and requires a reason for a manual dose after switching', async () => {
    const store = await setup();
    await applyPrescription(
      store,
      { ...fields, doseMg: '1,01' },
      { mode: 'replace', previous: store.prescriptions()[0] },
      'keep',
    );
    const { root, click, change } = render(Injection);
    click('app-moment .time button');
    change('#plan', 'p3');
    click('section > .time button.secondary');
    change('[inputmode=decimal]', '1');
    change('#plan', '');
    expect(root.textContent).toContain('Pauta: 1,01 mg');
    click('[type=submit]');
    await settle();
    expect(root.textContent).toContain('Indica el motivo del cambio.');
    expect(root.querySelector<HTMLInputElement>('[inputmode=decimal]')?.value).toBe('1');
  });
  it('blocks a day without a prescription and offers the guarded treatment link', async () => {
    const store = await setup();
    await applyPrescription(
      store,
      { ...fields, startsOn: shift(today, 1) },
      { mode: 'edit', previous: store.prescriptions()[0] },
    );
    const { root, click } = render(Injection);
    click('app-moment .time button');
    expect(root.querySelector<HTMLSelectElement>('#plan')?.value).toBe('');
    expect(root.querySelector('[role=alert]')?.textContent).toContain(
      'No hay ninguna pauta en esa fecha.',
    );
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/tratamiento');
    click('[type=submit]');
    await settle();
    expect(store.records()).toHaveLength(3);
  });
});

it('names both date actions and announces manual and generated counts', async () => {
  await setup();
  const { root, click, change, fixture } = render(PlannedDates);
  const actions = () => Array.from(root.querySelectorAll('section button'));
  for (const action of actions()) {
    expect(action.getAttribute('aria-label')).toBe(
      action.textContent.trim() +
        ' del ' +
        action.parentElement?.querySelector('strong')?.textContent,
    );
  }
  change('#manual select', 'sample');
  change('#manual input', today);
  click('#manual button');
  await settle();
  fixture.detectChanges();
  const status = root.querySelector('[role=status]')!;
  expect(status.textContent.trim()).toBe('1 fecha añadida. Guardado en este dispositivo.');
  change('#generated select', 'sample');
  change('#generated label:nth-of-type(2) input', shift(today, 40));
  change('#generated label:nth-of-type(3) input', shift(today, 89));
  click('#generated [type=submit]');
  click('#generated button[type=button]');
  await settle();
  fixture.detectChanges();
  expect(status.textContent.trim()).toBe('8 fechas añadidas. Guardado en este dispositivo.');
});

it('offers the dates of a prescription without any and stores them only when she saves', async () => {
  const store = await setup();
  for (const plan of store.plans.slice(3)) await store.toggle(plan)?.();
  await settle();
  const count = store.plans.length;
  const page = render(TreatmentPage);
  expect(page.root.textContent).toContain('No hay próximas fechas previstas.');
  const { root, click, fixture } = render(PlannedDates);
  expect(root.textContent).toContain('Todavía no están guardadas.');
  // The cancelled dates stay cancelled; the rest are ready to be saved.
  expect(root.querySelectorAll('#generated input:disabled')).toHaveLength(5);
  expect(root.querySelectorAll('#generated input:checked')).toHaveLength(7);
  expect(store.plans).toHaveLength(count);
  const leave = () => (fixture.componentInstance as PlannedDates).canLeave();
  expect(leave()).toBe(true);
  click('#generated button[type=button]');
  await settle();
  fixture.detectChanges();
  expect(store.plans).toHaveLength(count + 7);
  expect(store.upcoming()).toBe(true);
  expect(root.textContent).not.toContain('Todavía no están guardadas.');
  expect(leave()).toBe(true);
});
