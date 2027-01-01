import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../../core/auth/session.service';
import { SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { NOW, ZONE } from '../../shared/clock';
import { treatmentProviders, settle } from '../treatment/treatment-testing';
import { BodyPage } from './body-page';
import { MeasurementStore } from './measurement-store';
import { WeightStore } from './weight-store';
import { seedWeights } from './weight-testing';
import { seedMeasurements } from './measurement-testing';

const today = '2027-03-31';
function setup(seed = true) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ...treatmentProviders(),
      { provide: NOW, useValue: () => new Date(today + 'T12:00Z') },
      { provide: ZONE, useValue: () => 'Europe/Madrid' },
    ],
  });
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  if (seed) {
    seedWeights(server, today, 'Europe/Madrid');
    seedMeasurements(server, today);
  }
  const fixture = TestBed.createComponent(BodyPage);
  const root = fixture.nativeElement as HTMLElement;
  const weight = TestBed.inject(WeightStore);
  const measures = TestBed.inject(MeasurementStore);
  fixture.detectChanges();
  async function read() {
    await Promise.all([weight.reload(), measures.reload()]);
    fixture.detectChanges();
  }
  function choose(id: string) {
    const select = root.querySelector('select')!;
    select.value = id;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }
  function click(name: string) {
    Array.from(root.querySelectorAll('button'))
      .find((b) => b.textContent.trim() === name)!
      .click();
    fixture.detectChanges();
  }
  return { fixture, root, weight, read, choose, click };
}
it('hides unknown results, then distinguishes empty, outside and single point', async () => {
  const empty = setup(false);
  expect(empty.root.querySelector('app-line-chart')).toBeNull();
  expect(empty.root.textContent).not.toContain('no hay datos');
  await empty.read();
  expect(empty.root.textContent?.match(/Todavía no hay datos para la gráfica/g)).toHaveLength(2);
});
it('keeps the explicit zone across reloads, resets selection and clears the session', async () => {
  const { read, choose, click, root, fixture } = setup();
  await read();
  const select = root.querySelector('select')!;
  expect(select.options.length).toBe(9);
  expect(select.value).toBe('waist');
  const chart = root.querySelectorAll('app-line-chart')[1];
  const [prev, next] = chart.querySelectorAll('button');
  expect(next.disabled).toBe(true);
  prev.click();
  fixture.detectChanges();
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('80,0 cm');
  prev.click();
  fixture.detectChanges();
  expect(prev.disabled).toBe(true);
  click('3 meses');
  expect(next.disabled).toBe(true);
  expect(chart.querySelector('strong')?.textContent).toContain('79,5 cm');
  choose('chest');
  expect(chart.textContent).toContain('Con otro registro verás la evolución.');
  expect(chart.querySelector('.hollow')).toBeTruthy();
  await read();
  expect(select.value).toBe('chest');
  click('1 mes');
  expect(root.textContent).toContain('No hay datos en este periodo.');
  choose('waist');
  expect(root.querySelectorAll('app-line-chart .legend')).toHaveLength(0);
  choose('hip');
  click('Todo');
  expect(root.textContent).toContain('100,0 cm');
  (TestBed.inject(SessionService).state$ as BehaviorSubject<SessionState>).next('signed-out');
  fixture.detectChanges();
  expect(root.querySelector('select,app-line-chart,.periods')).toBeNull();
  expect(root.textContent).not.toMatch(/100,0 cm|71,2 kg/);
});
it('keeps keyboard selection when layout replays a stationary pointer', async () => {
  const { read, root, fixture } = setup();
  await read();
  const chart = root.querySelector('app-line-chart')!;
  const image = chart.querySelector('svg')!;
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 150));
  const hover = () => {
    image.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, clientY: 10 }));
    fixture.detectChanges();
  };
  hover();
  const [previous, next] = chart.querySelectorAll('button');
  expect(previous.disabled).toBe(true);
  next.click();
  fixture.detectChanges();
  hover();
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('72,0 kg');
  expect(previous.disabled).toBe(false);
});
it('moves a corrected point and updates its value without remounting', async () => {
  const { read, root, weight, fixture } = setup();
  await read();
  const chart = root.querySelector('app-line-chart')!;
  const before = chart.querySelector('polyline')!.getAttribute('points');
  const original = weight.rows().find((r) => r.weightKg === 71.2)!;
  await weight.prepare(
    { ...original, weightKg: 74.55, measuredAt: '2027-03-18T10:00Z' },
    original,
  )!();
  await settle();
  fixture.detectChanges();
  expect(chart.querySelector('polyline')!.getAttribute('points')).not.toBe(before);
  expect(chart.querySelector('strong')?.textContent).toContain('18/03/2027 · 11:00 · 74,55 kg');
  expect(chart.querySelectorAll('[role=img]')).toHaveLength(1);
  expect(chart.querySelector('svg')?.getAttribute('aria-label')).toContain('3 puntos');
});
