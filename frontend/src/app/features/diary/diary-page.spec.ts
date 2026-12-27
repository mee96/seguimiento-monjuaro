import { TestBed } from '@angular/core/testing';
import { treatmentProviders, loaded } from '../treatment/treatment-testing';
import { administration } from '../treatment/mapping';
import { SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { By } from '@angular/platform-browser';
import { DiaryPage } from './diary-page';
import { TODAY } from './dates';
import { WeekStrip } from './week-strip';
import { NOW, ZONE } from '../treatment/treatment-store';

function setup(today = '2027-02-16', zone = 'Europe/Madrid') {
  TestBed.configureTestingModule({
    providers: [
      ...treatmentProviders(),
      { provide: TODAY, useValue: () => today },
      { provide: NOW, useValue: () => new Date(today + 'T12:00Z') },
      { provide: ZONE, useValue: () => zone },
    ],
  });
  const fixture = TestBed.createComponent(DiaryPage);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const button = (label: string) =>
    Array.from(root.querySelectorAll('button')).find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent.trim()).startsWith(label),
    )!;
  const click = (label: string) => {
    button(label).click();
    fixture.detectChanges();
  };
  const count = () => root.querySelector('.summary strong')?.textContent;
  const tile = (index: number) => root.querySelectorAll('app-section-tile button')[index];
  return { fixture, root, button, click, count, tile };
}
describe('Diary page', () => {
  it('opens one editor, focuses the heading and returns to its tile', async () => {
    const { fixture, root, click, tile } = setup();
    expect(root.querySelector('app-section-editor')).toBeNull();
    click('Dolor');
    await fixture.whenStable();
    expect(document.activeElement).toBe(root.querySelector('#editor-heading'));
    expect(tile(2).getAttribute('aria-expanded')).toBe('true');
    click('Intestinal');
    expect(root.querySelectorAll('app-section-editor')).toHaveLength(1);
    click('Hecho');
    await fixture.whenStable();
    expect(document.activeElement).toBe(tile(3));
    expect(tile(3).getAttribute('aria-expanded')).toBe('false');
  });
  it('guards tomorrow even on an emitted event and moves seven days', () => {
    const { fixture, button, click } = setup();
    const strip = fixture.debugElement.query(By.directive(WeekStrip))
      .componentInstance as WeekStrip;
    expect(button('Semana siguiente').disabled).toBe(true);
    strip.pick.emit('2027-02-17');
    strip.move.emit(7);
    fixture.detectChanges();
    expect(strip.selected()).toBe('2027-02-16');
    click('Semana anterior');
    expect(strip.selected()).toBe('2027-02-09');
    click('Semana siguiente');
    expect(strip.selected()).toBe('2027-02-16');
  });
  it('retains drafts by day and toggles intensity independently of selection', () => {
    const { root, click, count, tile, button } = setup();
    click('Intestinal');
    click('Diarrea');
    expect(root.textContent).toContain('Elige la intensidad.');
    for (const label of ['Leve', 'Moderada', 'Intensa'])
      expect(button(label).getAttribute('aria-pressed')).toBe('false');
    expect(count()).toBe('5 de 7 apartados');
    expect(tile(3).textContent).toContain('Sin registrar');
    click('Hecho');
    click('Intestinal');
    expect(button('Diarrea').getAttribute('aria-pressed')).toBe('true');
    click('lunes 15');
    click('Intestinal');
    expect(button('Diarrea').getAttribute('aria-pressed')).toBe('false');
    click('Estreñimiento');
    click('Intensa');
    click('martes 16');
    click('Intestinal');
    expect(root.textContent).toContain('Elige la intensidad.');
    click('Moderada');
    expect(tile(3).textContent).toContain('Diarrea moderada');
    expect(count()).toBe('6 de 7 apartados');
    click('Moderada');
    expect(count()).toBe('5 de 7 apartados');
    expect(root.textContent).toContain('Elige la intensidad.');
    click('Diarrea');
    expect(root.textContent).not.toContain('Quitar registro');
    click('lunes 15');
    expect(tile(3).textContent).toContain('Estreñimiento intensa');
  });
  it('keeps Sin síntomas until Otro has both text and intensity', () => {
    const { fixture, root, click, tile } = setup();
    click('Dolor');
    click('Otro');
    expect(root.textContent).toContain('Escribe qué síntoma es.');
    click('Leve');
    expect(tile(2).textContent).toContain('Sin síntomas');
    const field = root.querySelector('input')!;
    expect(field.maxLength).toBe(120);
    field.value = 'Ejemplo';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(tile(2).textContent).toContain('Ejemplo leve');
    click('Leve');
    expect(tile(2).textContent).toContain('Sin registrar');
    expect(field.value).toBe('Ejemplo');
  });
  it.each(['Sin síntomas', 'Quitar registro'])('confirms %s even with only drafts', (action) => {
    const { root, click, button, tile } = setup();
    click('Intestinal');
    click('Diarrea');
    click(action);
    expect(root.textContent).toContain('Se borrarán los valores de este apartado.');
    click('Cancelar');
    expect(button('Diarrea').getAttribute('aria-pressed')).toBe('true');
    click(action);
    click('Borrar y continuar');
    expect(button('Diarrea').getAttribute('aria-pressed')).toBe('false');
    expect(tile(3).textContent).toContain(action === 'Sin síntomas' ? action : 'Sin registrar');
  });
  it('confirms clearing scores, cancels without loss and lets scores replace quick states', () => {
    const { click, tile, root } = setup();
    click('Energía y descanso');
    click('Quitar registro');
    click('Cancelar');
    expect(tile(0).textContent).toContain('Energía 3');
    click('Como siempre, sin puntuar');
    click('Borrar y continuar');
    expect(root.querySelector('.scale [aria-pressed=true]')).toBeNull();
    expect(tile(0).textContent).toContain('Como siempre');
    click('3');
    expect(tile(0).textContent).toContain('Energía 3');
    click('3');
    expect(tile(0).textContent).toContain('Sin registrar');
    click('Como siempre, sin puntuar');
    click('Quitar registro');
    expect(root.textContent).not.toContain('Borrar y continuar');
    expect(tile(0).textContent).toContain('Sin registrar');
  });

  it('keeps confirmations scoped to one section and pending on the original entry', () => {
    const { root, click, tile } = setup();
    click('Digestivo');
    click('Quitar registro');
    click('Apetito');
    expect(root.textContent).not.toContain('Borrar y continuar');
    click('Más');
    expect(tile(5).textContent).toContain('más');
    expect(tile(5).textContent).not.toContain('Pendiente de enviar');
    click('Digestivo');
    click('Quitar registro');
    click('Borrar y continuar');
    expect(tile(4).textContent).toContain('Sin registrar');
    expect(tile(4).textContent).toContain('Pendiente de enviar');
  });
  it('limits notes and hides their contents outside the editor', () => {
    const { root, fixture, click, tile } = setup();
    click('Notas personales');
    const field = root.querySelector('textarea')!;
    expect(field.maxLength).toBe(2000);
    field.value = 'Paseo';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    click('Hecho');
    expect(tile(6).textContent).toContain('Con notas');
    expect(root.textContent).not.toContain('Paseo');
  });
});

describe('Monthly diary', () => {
  it('shows section marks, real injections, today and disabled future days', async () => {
    const { root, click, button } = setup();
    await loaded();
    expect(button('Hoy').getAttribute('aria-pressed')).toBe('true');
    click('Mes');
    expect(button('Mes siguiente').disabled).toBe(true);
    expect(root.textContent).toContain('1 día completo de 16');
    expect(button('11 de febrero, 7 de 7 apartados').classList).toContain('filled');
    expect(button('11 de febrero').textContent).toContain('✓');
    expect(button('16 de febrero, 5 de 7 apartados, hoy').classList).toContain('today');
    expect(button('16 de febrero').classList).toContain('soft');
    expect(button('16 de febrero').textContent).toContain('5/7');
    expect(button('7 de febrero, sin registrar').style.borderStyle).toBe('dashed');
    expect(button('7 de febrero').textContent).toContain('–');
    expect(button('17 de febrero').disabled).toBe(true);
    expect(button('17 de febrero').querySelector('b')?.textContent).toBe('');
    expect(button('14 de febrero').querySelector('app-icon')).toBeNull();
    expect(
      button('1 de febrero, sin registrar, día de inyección').querySelector('app-icon'),
    ).toBeTruthy();
    click('1 de febrero');
    expect(root.textContent).toContain('Día de inyección, 09:10');
    expect(root.querySelectorAll('.detail app-record-status')).toHaveLength(7);
    click('11 de febrero');
    expect(root.textContent).toContain('Ver o editar este día');
    expect(root.textContent).toContain('Con notas');
    expect(root.textContent).not.toContain('Tarde de lectura');
    click('Mes anterior');
    expect(button('31 de enero').querySelector('app-icon')).toBeNull();
    expect(root.textContent).toContain('Toca un día para ver sus apartados.');
  });
  it.each([
    ['2027-02-28', 28, '1'],
    ['2024-02-29', 29, '4'],
    ['2027-04-30', 30, '4'],
    ['2027-08-31', 31, '7'],
  ])('places every day of %s', (today, length, start) => {
    const { root, click } = setup(today);
    click('Mes');
    const days = root.querySelectorAll<HTMLButtonElement>('app-month-grid button');
    expect(days).toHaveLength(length);
    expect(days[0].style.gridColumnStart).toBe(start);
  });
  it.each([
    ['2027-03-28', '2027-03-27T23:15Z', '2027-03-28T01:10Z', '03:10'],
    ['2027-10-31', '2027-10-30T22:15Z', '2027-10-31T02:10Z', '03:10'],
  ])('uses the administration zone through %s', async (today, first, last, time) => {
    const { click, root } = setup(today, 'UTC');
    const store = await loaded();
    for (const instant of [first, last])
      (TestBed.inject(SYNC_TRANSPORT) as FakeServer).seed(
        'administration',
        administration.write({
          ...store.records()[0],
          id: instant,
          plannedDoseId: null,
          administeredAt: instant,
          administeredTz: 'Europe/Madrid',
        }),
      );
    await store.reload();
    click('Mes');
    expect(root.textContent).toContain('Día de inyección, 00:15, ' + time);
    expect(root.querySelector('.today app-icon')).toBeTruthy();
    expect(root.querySelectorAll('app-month-grid app-icon')).toHaveLength(4);
  });
  it('keeps notes and incomplete symptoms through view and month changes', () => {
    const { click, root, fixture, button } = setup();
    click('Notas personales');
    const field = root.querySelector('textarea')!;
    field.value = 'Mi ejemplo';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    click('Intestinal');
    click('Diarrea');
    click('Mes');
    expect(button('16 de febrero, 6 de 7 apartados, hoy')).toBeTruthy();
    click('Mes anterior');
    click('Mes siguiente');
    click('Hoy');
    click('Intestinal');
    expect(root.textContent).toContain('Elige la intensidad.');
    click('Notas personales');
    expect(root.querySelector('textarea')?.value).toBe('Mi ejemplo');
  });
  it('opens December across the year and reaches the current week', async () => {
    const { click, button, root, fixture } = setup();
    click('Mes');
    click('Mes anterior');
    click('Mes anterior');
    click('12 de diciembre');
    click('Completar este día');
    await fixture.whenStable();
    expect(document.activeElement).toBe(root.querySelector('.summary h2'));
    expect(button('sábado 12 de diciembre').getAttribute('aria-pressed')).toBe('true');
    for (let i = 0; i < 9; i++) click('Semana siguiente');
    expect(button('Semana siguiente').disabled).toBe(true);
    expect(button('martes 16 de febrero')).toBeTruthy();
  });
});
