import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';

const pages = [
  ['/', 'Inicio'],
  ['/diario', 'Diario'],
  ['/registrar', 'Registrar'],
  ['/cuerpo', 'Cuerpo'],
  ['/tratamiento', 'Tratamiento'],
];

async function render(url: string) {
  TestBed.configureTestingModule({ providers: [provideRouter(routes)] });
  const fixture = TestBed.createComponent(App);
  fixture.detectChanges();
  await TestBed.inject(Router).navigateByUrl(url);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('Navigation', () => {
  it.each(pages)('renders %s with its title and current link', async (url, title) => {
    const app = await render(url);
    expect(document.title).toBe(title);
    expect(app.querySelector('h1')?.textContent).toBe(title);
    if (url === '/diario') expect(app.querySelectorAll('app-section-tile')).toHaveLength(7);
    else expect(app.querySelector('main .card')?.textContent).toBe('Pantalla en preparación.');
    const active = app.querySelectorAll('nav a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute('href')).toBe(url);
    expect(
      Array.from(app.querySelectorAll('nav a'), (link) => link.getAttribute('aria-label')),
    ).toEqual(
      window.matchMedia('(min-width: 1024px)').matches
        ? ['Registrar', 'Inicio', 'Diario', 'Cuerpo', 'Tratamiento']
        : pages.map((page) => page[1]),
    );
  });
  it('redirects unknown addresses to Inicio', async () => {
    const app = await render('/desconocida');
    expect(TestBed.inject(Router).url).toBe('/');
    expect(app.querySelector('h1')?.textContent).toBe('Inicio');
  });
  it('shows all statuses and keeps pending alongside the main status', async () => {
    const app = await render('/estilos');
    expect(document.title).toBe('Estilos');
    expect(app.querySelectorAll('nav a')).toHaveLength(5);
    expect(
      Array.from(app.querySelectorAll('app-record-status'), (status) =>
        Array.from(status.children, (child) => child.textContent?.trim()),
      ),
    ).toEqual([
      ['Sin registrar'],
      ['Como siempre'],
      ['Sin síntomas'],
      ['Registrado', 'Pendiente de enviar'],
      ['Dos versiones, elige una'],
    ]);
  });
});
