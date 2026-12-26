import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { SessionService } from '../../core/auth/session.service';
import { Injection } from './injection';
import { TreatmentPage } from './treatment-page';
import { TreatmentStore } from './treatment-store';

it('formats fractional doses on both screens and announces edits', () => {
  let info: unknown;
  TestBed.configureTestingModule({
    providers: [
      {
        provide: Router,
        useValue: {
          currentNavigation: () => ({ extras: { info } }),
          navigateByUrl: (_url: string, extras: { info: string }) => {
            info = extras.info;
          },
        },
      },
      { provide: SessionService, useValue: { state: 'ready' } },
    ],
  });
  const store = TestBed.inject(TreatmentStore);
  store.prescriptions()[0].doseMg = 0.5;
  const record = {
    ...store.records()[0],
    id: 'fraction',
    plannedDoseId: null,
    doseMg: 0.5,
    prescribedDoseMg: 0.5,
  };
  store.apply(record);
  info = { edit: record.id };
  const form = TestBed.createComponent(Injection);
  form.detectChanges();
  const root = form.nativeElement as HTMLElement;
  expect(root.textContent).toContain('Pauta: 0,5 mg cada 7 días');
  expect(root.textContent).toContain('La de tu pauta · 0,5 mg');
  root.querySelector('form')?.dispatchEvent(new Event('submit'));
  expect(info).toBe('edited');
  const page = TestBed.createComponent(TreatmentPage);
  page.detectChanges();
  const content = page.nativeElement as HTMLElement;
  expect(content.textContent).toContain('0,5 mg cada 7 días');
  expect(content.querySelector('[role=status]')?.textContent?.trim()).toBe(
    'Cambios aplicados a los datos de ejemplo. Se perderán al recargar.',
  );
});
