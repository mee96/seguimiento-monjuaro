import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DiaryPage } from './diary-page';
import { TODAY } from './dates';
import { WeekStrip } from './week-strip';

function setup() {
  TestBed.configureTestingModule({ providers: [{ provide: TODAY, useValue: () => '2027-02-16' }] });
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
