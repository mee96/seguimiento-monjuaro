import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';

describe('Hoy', () => {
  let screen: HTMLElement;

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideRouter(routes)] });
    const harness = await RouterTestingHarness.create('/');
    const element = harness.routeNativeElement;
    if (!element) {
      throw new Error('The default route did not render');
    }
    screen = element;
  });

  it('shows a single title and the date', () => {
    expect(screen.querySelectorAll('h1')).toHaveLength(1);
    expect(screen.querySelector('h1')?.textContent).toBe('Hoy');
    expect(screen.querySelector('header p')?.textContent).toBe('Viernes, 15 de enero');
  });

  it('labels the data as fictional', () => {
    expect(screen.querySelector('header span')?.textContent).toBe('Datos de ejemplo');
  });

  it('shows the three cards with their statuses and descriptions', () => {
    const cards = Array.from(screen.querySelectorAll('article'), (card) => [
      card.querySelector('h2')?.textContent,
      card.querySelector('span')?.textContent,
      card.querySelector('p')?.textContent,
    ]);
    expect(cards).toEqual([
      ['Diario de bienestar', 'Sin registrar', 'Todavía no hay ninguna entrada para hoy.'],
      ['Inyección', 'Planificada', 'Una fecha planificada no cuenta como administrada.'],
      ['Medidas', 'Sin registrar', 'No hay medidas registradas hoy.'],
    ]);
  });
});
