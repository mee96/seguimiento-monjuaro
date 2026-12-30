import { DiaryStore } from './diary-store';
import { seedDiary } from './diary-testing';
import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { treatmentProviders, loaded, settle } from '../treatment/treatment-testing';
import { administration } from '../treatment/mapping';
import { SyncService, SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { By } from '@angular/platform-browser';
import { DiaryPage } from './diary-page';
import { TODAY } from './dates';
import { WeekStrip } from './week-strip';
import { NOW, ZONE } from '../treatment/treatment-store';

async function setup(today = '2027-02-16', zone = 'Europe/Madrid') {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ...treatmentProviders(),
      { provide: TODAY, useValue: () => today },
      { provide: NOW, useValue: () => new Date(today + 'T12:00Z') },
      { provide: ZONE, useValue: () => zone },
    ],
  });
  await seedDiary(TestBed.inject(SYNC_TRANSPORT) as FakeServer, TestBed.inject(SyncService), today);
  await TestBed.inject(DiaryStore).reload();
  const fixture = TestBed.createComponent(DiaryPage);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const dialog = root.querySelector('dialog')!;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const button = (label: string) =>
    Array.from(root.querySelectorAll('button')).find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent.trim()).startsWith(label),
    )!;
  const click = async (label: string) => {
    button(label).click();
    await settle();
    if (dialog.open) {
      expect(dialog.textContent).toContain('Este síntoma está incompleto y no se guardará.');
      button('Salir sin guardar').click();
      await settle();
    }
    fixture.detectChanges();
  };
  const count = () => root.querySelector('.summary strong')?.textContent;
  const tile = (index: number) => root.querySelectorAll('app-section-tile button')[index];
  return { fixture, root, button, click, count, tile };
}
describe('Diary page', () => {
  it('opens one editor, focuses the heading and returns to its tile', async () => {
    const { fixture, root, click, tile } = await setup();
    expect(root.querySelector('app-section-editor')).toBeNull();
    await click('Dolor');
    await fixture.whenStable();
    expect(document.activeElement).toBe(root.querySelector('#editor-heading'));
    expect(tile(2).getAttribute('aria-expanded')).toBe('true');
    await click('Intestinal');
    expect(root.querySelectorAll('app-section-editor')).toHaveLength(1);
    await click('Hecho');
    await fixture.whenStable();
    expect(document.activeElement).toBe(tile(3));
    expect(tile(3).getAttribute('aria-expanded')).toBe('false');
  });
  it('guards tomorrow even on an emitted event and moves seven days', async () => {
    const { fixture, button, click } = await setup();
    const strip = fixture.debugElement.query(By.directive(WeekStrip))
      .componentInstance as WeekStrip;
    expect(button('Semana siguiente').disabled).toBe(true);
    strip.pick.emit('2027-02-17');
    strip.move.emit(7);
    fixture.detectChanges();
    expect(strip.selected()).toBe('2027-02-16');
    await click('Semana anterior');
    expect(strip.selected()).toBe('2027-02-09');
    await click('Semana siguiente');
    expect(strip.selected()).toBe('2027-02-16');
  });
  it('retains drafts by day and toggles intensity independently of selection', async () => {
    const { root, click, count, tile, button } = await setup();
    await click('Intestinal');
    await click('Diarrea');
    expect(root.textContent).toContain('Elige la intensidad.');
    for (const label of ['Leve', 'Moderada', 'Intensa'])
      expect(button(label).getAttribute('aria-pressed')).toBe('false');
    expect(count()).toBe('5 de 7 apartados');
    expect(tile(3).textContent).toContain('Sin registrar');
    await click('Hecho');
    await click('Intestinal');
    expect(button('Diarrea').getAttribute('aria-pressed')).toBe('true');
    await click('lunes 15');
    await click('Intestinal');
    expect(button('Diarrea').getAttribute('aria-pressed')).toBe('false');
    await click('Estreñimiento');
    await click('Intensa');
    await click('martes 16');
    await click('Intestinal');
    expect(root.textContent).toContain('Elige la intensidad.');
    await click('Moderada');
    expect(tile(3).textContent).toContain('Diarrea moderada');
    expect(count()).toBe('6 de 7 apartados');
    await click('Moderada');
    expect(count()).toBe('5 de 7 apartados');
    expect(root.textContent).toContain('Elige la intensidad.');
    await click('Diarrea');
    expect(root.textContent).not.toContain('Quitar registro');
    await click('lunes 15');
    expect(tile(3).textContent).toContain('Estreñimiento intensa');
  });
  it('keeps Sin síntomas until Otro has both text and intensity', async () => {
    const { fixture, root, click, tile } = await setup();
    await click('Dolor');
    await click('Otro');
    expect(root.textContent).toContain('Escribe qué síntoma es.');
    await click('Leve');
    expect(tile(2).textContent).toContain('Sin síntomas');
    const field = root.querySelector('input')!;
    expect(field.maxLength).toBe(120);
    field.value = 'Ejemplo';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(tile(2).textContent).toContain('Ejemplo leve');
    await click('Leve');
    expect(tile(2).textContent).toContain('Sin registrar');
    expect(field.value).toBe('Ejemplo');
  });
  it.each(['Sin síntomas', 'Quitar registro'])(
    'confirms %s even with only drafts',
    async (action) => {
      const { root, click, button, tile } = await setup();
      await click('Intestinal');
      await click('Diarrea');
      await click(action);
      expect(root.textContent).toContain('Se borrarán los valores de este apartado.');
      await click('Cancelar');
      expect(button('Diarrea').getAttribute('aria-pressed')).toBe('true');
      await click(action);
      await click('Borrar y continuar');
      expect(button('Diarrea').getAttribute('aria-pressed')).toBe('false');
      expect(tile(3).textContent).toContain(action === 'Sin síntomas' ? action : 'Sin registrar');
    },
  );
  it('confirms clearing scores, cancels without loss and lets scores replace quick states', async () => {
    const { click, tile, root } = await setup();
    await click('Energía y descanso');
    await click('Quitar registro');
    await click('Cancelar');
    expect(tile(0).textContent).toContain('Energía 3');
    await click('Como siempre, sin puntuar');
    await click('Borrar y continuar');
    expect(root.querySelector('.scale [aria-pressed=true]')).toBeNull();
    expect(tile(0).textContent).toContain('Como siempre');
    await click('3');
    expect(tile(0).textContent).toContain('Energía 3');
    await click('3');
    expect(tile(0).textContent).toContain('Sin registrar');
    await click('Como siempre, sin puntuar');
    await click('Quitar registro');
    expect(root.textContent).not.toContain('Borrar y continuar');
    expect(tile(0).textContent).toContain('Sin registrar');
  });

  it('keeps confirmations scoped to one section and pending on the original entry', async () => {
    const { root, click, tile } = await setup();
    await click('Digestivo');
    await click('Quitar registro');
    await click('Apetito');
    expect(root.textContent).not.toContain('Borrar y continuar');
    await click('Más');
    expect(tile(5).textContent).toContain('más');
    expect(tile(5).textContent).not.toContain('Pendiente de enviar');
    await click('Digestivo');
    await click('Quitar registro');
    await click('Borrar y continuar');
    expect(tile(4).textContent).toContain('Sin registrar');
    expect(tile(4).textContent).toContain('Pendiente de enviar');
  });
  it('limits notes and hides their contents outside the editor', async () => {
    const { root, fixture, click, tile } = await setup();
    await click('Notas personales');
    const field = root.querySelector('textarea')!;
    expect(field.maxLength).toBe(2000);
    field.value = 'Paseo';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await click('Hecho');
    expect(tile(6).textContent).toContain('Con notas');
    expect(root.textContent).not.toContain('Paseo');
  });
});

describe('Monthly diary', () => {
  it('shows section marks, real injections, today and disabled future days', async () => {
    const { root, click, button } = await setup();
    await loaded();
    expect(button('Hoy').getAttribute('aria-pressed')).toBe('true');
    await click('Mes');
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
    await click('1 de febrero');
    expect(root.textContent).toContain('Día de inyección, 09:10');
    expect(root.querySelectorAll('.detail app-record-status')).toHaveLength(7);
    await click('11 de febrero');
    expect(root.textContent).toContain('Ver o editar este día');
    expect(root.textContent).toContain('Con notas');
    expect(root.textContent).not.toContain('Tarde de lectura');
    await click('Mes anterior');
    expect(button('31 de enero').querySelector('app-icon')).toBeNull();
    expect(root.textContent).toContain('Toca un día para ver sus apartados.');
  });
  it.each([
    ['2027-02-28', 28, '1'],
    ['2024-02-29', 29, '4'],
    ['2027-04-30', 30, '4'],
    ['2027-08-31', 31, '7'],
  ])('places every day of %s', async (today, length, start) => {
    const { root, click } = await setup(today);
    await click('Mes');
    const days = root.querySelectorAll<HTMLButtonElement>('app-month-grid button');
    expect(days).toHaveLength(length);
    expect(days[0].style.gridColumnStart).toBe(start);
  });
  it.each([
    ['2027-03-28', '2027-03-27T23:15Z', '2027-03-28T01:10Z', '03:10'],
    ['2027-10-31', '2027-10-30T22:15Z', '2027-10-31T02:10Z', '03:10'],
  ])('uses the administration zone through %s', async (today, first, last, time) => {
    const { click, root } = await setup(today, 'UTC');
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
    await click('Mes');
    expect(root.textContent).toContain('Día de inyección, 00:15, ' + time);
    expect(root.querySelector('.today app-icon')).toBeTruthy();
    expect(root.querySelectorAll('app-month-grid app-icon')).toHaveLength(4);
  });
  it('keeps notes and incomplete symptoms through view and month changes', async () => {
    const { click, root, fixture, button } = await setup();
    await click('Notas personales');
    const field = root.querySelector('textarea')!;
    field.value = 'Mi ejemplo';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await click('Intestinal');
    await click('Diarrea');
    await click('Mes');
    expect(button('16 de febrero, 6 de 7 apartados, hoy')).toBeTruthy();
    await click('Mes anterior');
    await click('Mes siguiente');
    await click('Hoy');
    await click('Intestinal');
    expect(root.textContent).toContain('Elige la intensidad.');
    await click('Notas personales');
    expect(root.querySelector('textarea')?.value).toBe('Mi ejemplo');
  });
  it('opens December across the year and reaches the current week', async () => {
    const { click, button, root, fixture } = await setup();
    await click('Mes');
    await click('Mes anterior');
    await click('Mes anterior');
    await click('12 de diciembre');
    await click('Completar este día');
    await fixture.whenStable();
    expect(document.activeElement).toBe(root.querySelector('.summary h2'));
    expect(button('sábado 12 de diciembre').getAttribute('aria-pressed')).toBe('true');
    for (let i = 0; i < 9; i++) await click('Semana siguiente');
    expect(button('Semana siguiente').disabled).toBe(true);
    expect(button('martes 16 de febrero')).toBeTruthy();
  });
});

describe('Automatic saving', () => {
  afterEach(() => vi.useRealTimers());
  it('coalesces five presses and writes again only after a new change', async () => {
    const { fixture, click, button, root } = await setup();
    await click('Energía y descanso');
    const save = vi.spyOn(TestBed.inject(SyncService), 'enqueueSave');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 0; i < 5; i++) {
      button('Media hora más').click();
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(300);
    }
    await vi.advanceTimersByTimeAsync(1699);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    fixture.detectChanges();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][3]).toEqual({ sleep_h: 10 });
    expect(root.querySelector('app-section-editor [aria-live]')?.textContent).toContain(
      'Guardado en este dispositivo.',
    );
    button('Media hora menos').click();
    fixture.detectChanges();
    button('Media hora más').click();
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
  });
  it.each(['Hecho', 'Dolor', 'lunes 15', 'Mes', 'route', 'background'])(
    'flushes immediately on %s',
    async (destination) => {
      const { fixture, button, click, root } = await setup();
      await click('Energía y descanso');
      const save = vi.spyOn(TestBed.inject(SyncService), 'enqueueSave');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      button('Media hora más').click();
      fixture.detectChanges();
      if (destination === 'route') expect(await fixture.componentInstance.canLeave()).toBe(true);
      else if (destination === 'background') {
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        hidden.mockRestore();
      } else button(destination).click();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][3]).toEqual({ sleep_h: 8 });
      if (destination === 'Mes')
        expect(root.querySelector('.detail')?.textContent).toContain('8 h');
    },
  );
  it('keeps a second change during local storage', async () => {
    const { fixture, button, click, root } = await setup();
    await click('Energía y descanso');
    const sync = TestBed.inject(SyncService);
    const enqueue = sync.enqueueSave.bind(sync);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const save = vi.spyOn(sync, 'enqueueSave').mockImplementationOnce(async (...args) => {
      await gate;
      return enqueue(...args);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    button('Media hora más').click();
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(2000);
    fixture.detectChanges();
    expect(root.textContent).toContain('Guardando…');
    button('Media hora más').click();
    fixture.detectChanges();
    button('Hecho').click();
    release();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(save.mock.calls.map((args) => args[3])).toEqual([{ sleep_h: 8 }, { sleep_h: 8.5 }]);
    expect(root.querySelector('app-section-editor')).toBeNull();
  });
  it('keeps a failed draft, asks before leaving and retries on request', async () => {
    const { fixture, button, click, root } = await setup();
    await click('Energía y descanso');
    const save = vi
      .spyOn(TestBed.inject(SyncService), 'enqueueSave')
      .mockRejectedValueOnce(new Error());
    await click('Media hora más');
    button('Hecho').click();
    await settle();
    fixture.detectChanges();
    expect(root.querySelector('dialog')?.open).toBe(true);
    expect(root.textContent).toContain('No se ha podido guardar en este dispositivo.');
    await click('Seguir editando');
    expect(root.querySelector('output')?.textContent).toContain('8 h');
    await click('Volver a intentar');
    expect(save).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain('Guardado en este dispositivo.');
  });
  it('saves complete symptoms, asks on exit and lets her finish the draft', async () => {
    const { fixture, button, click, root } = await setup();
    await click('Intestinal');
    await click('Diarrea');
    await click('Moderada');
    await click('Otro');
    button('Mes').click();
    await settle();
    fixture.detectChanges();
    expect(root.querySelector('dialog')?.open).toBe(true);
    expect(root.textContent).toContain('Este síntoma está incompleto y no se guardará.');
    const rows = await TestBed.inject(SyncService).localEntries('diary_symptom');
    expect(rows.filter((r) => r.kind === 'insert').map((r) => r.payload?.['kind'])).toEqual([
      'diarrhoea',
    ]);
    await click('Seguir editando');
    expect(root.textContent).toContain('Escribe qué síntoma es.');
  });
});

it('updates the week and month immediately when a previously empty day is recorded', async () => {
  const { click, button } = await setup();
  await click('sábado 13');
  expect(button('sábado 13').getAttribute('aria-label')).toContain('sin registros');
  await click('Ánimo');
  await click('Como siempre, sin puntuar');
  await click('Hecho');
  expect(button('sábado 13').getAttribute('aria-label')).toContain('solo como siempre');
  await click('Mes');
  expect(button('13 de febrero, 1 de 7 apartados').textContent).toContain('1/7');
});
