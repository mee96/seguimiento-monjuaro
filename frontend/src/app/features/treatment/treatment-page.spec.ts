import { SYNC_TRANSPORT } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { administration } from './mapping';
import { treatmentProviders, loaded, settle } from './treatment-testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { Injection } from './injection';
import { TreatmentPage } from './treatment-page';

it('formats fractional doses on both screens and announces edits', async () => {
  let info: unknown;
  TestBed.configureTestingModule({
    providers: [
      ...treatmentProviders(),
      {
        provide: Router,
        useValue: {
          currentNavigation: () => ({ extras: { info } }),
          navigateByUrl: (_url: string, extras: { info: string }) => {
            info = extras.info;
          },
        },
      },
    ],
  });
  const store = await loaded();
  const server = TestBed.inject(SYNC_TRANSPORT) as FakeServer;
  server.touch('prescription', 'sample', { dose_mg: 0.5 });
  const record = {
    ...store.records()[0],
    id: 'fraction',
    plannedDoseId: null,
    doseMg: 0.5,
    prescribedDoseMg: 0.5,
  };
  server.seed('administration', administration.write(record));
  await store.reload();
  info = { edit: record.id };
  const form = TestBed.createComponent(Injection);
  form.detectChanges();
  const root = form.nativeElement as HTMLElement;
  expect(root.textContent).toContain('Pauta: 0,5 mg cada 7 días');
  expect(root.textContent).toContain('La de tu pauta · 0,5 mg');
  const notes = root.querySelector<HTMLTextAreaElement>('#notes')!;
  notes.value = 'Ejemplo';
  notes.dispatchEvent(new Event('input'));
  root.querySelector('form')?.dispatchEvent(new Event('submit'));
  await settle();
  expect(info).toBe('saved');
  const page = TestBed.createComponent(TreatmentPage);
  page.detectChanges();
  const content = page.nativeElement as HTMLElement;
  expect(content.textContent).toContain('0,5 mg cada 7 días');
  expect(content.querySelector('[role=status]')?.textContent?.trim()).toBe(
    'Guardado en este dispositivo.',
  );
});
