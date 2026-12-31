import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../../core/auth/session.service';
import { storeFakeSession } from '../../core/auth/testing/fake-identity';
import { MemoryStore, SESSION_STORE } from '../../core/supabase/session-storage';
import { memoryOutboxFactory } from '../../core/sync/outbox-store';
import { OUTBOX_STORE_FACTORY, SYNC_TRANSPORT, SYNC_NOW } from '../../core/sync/sync.service';
import { FakeServer } from '../../core/sync/testing/fake-server';
import { local, shift, instants } from './dates';
import { NOW, ZONE, TreatmentStore } from './treatment-store';
import { Administration, Prescription } from './treatment';
import { administration, plannedDose, prescription } from './mapping';

export function sampleRecord(
  base = '2027-12-01',
  zone = 'UTC',
  days = -23,
  plannedDoseId: string | null = 'p0',
): Administration {
  return {
    id: crypto.randomUUID(),
    prescriptionId: 'sample',
    plannedDoseId,
    site: days === -15 ? 'thigh' : 'abdomen',
    side: days === -8 ? 'right' : 'left',
    administeredAt: new Date(instants(shift(base, days), '09:10', zone)[0]).toISOString(),
    administeredTz: zone,
    doseMg: 1,
    prescribedDoseMg: 1,
    doseNote: '',
    notes: '',
  };
}
export function samplePrescription(base: string): Prescription {
  return {
    id: 'sample',
    medication: 'Medicamento de ejemplo',
    doseMg: 1,
    intervalDays: 7,
    startsOn: shift(base, -23),
    endsOn: null,
    prescribedBy: '',
    notes: '',
  };
}
export function examples(base: string, zone: string) {
  const server = new FakeServer();
  server.seed('prescription', prescription.write(samplePrescription(base)));
  [-23, -16, -9, -2, 5, 12, 19, 26, 33].forEach((days, i) =>
    server.seed(
      'planned_dose',
      plannedDose.write({
        id: 'p' + i,
        prescriptionId: 'sample',
        plannedOn: shift(base, days),
        status: i === 2 ? 'cancelled' : 'planned',
        source: 'generated',
      }),
    ),
  );
  for (const [days, plan] of [
    [-23, 'p0'],
    [-15, 'p1'],
    [-8, null],
  ] as const)
    server.seed('administration', administration.write(sampleRecord(base, zone, days, plan)));
  return server;
}
export function transportProviders() {
  return [
    { provide: OUTBOX_STORE_FACTORY, useValue: memoryOutboxFactory().factory },
    {
      provide: SYNC_TRANSPORT,
      deps: [NOW, ZONE],
      useFactory: (now: () => Date, zone: () => string) =>
        examples(local(now(), zone()).day, zone()),
    },
    { provide: SYNC_NOW, useValue: () => 1800000000000 },
  ];
}
export function treatmentProviders() {
  const storage = new MemoryStore();
  storeFakeSession(storage);
  const state$ = new BehaviorSubject<SessionState>('ready');
  return [
    ...transportProviders(),
    { provide: SESSION_STORE, useValue: storage },
    {
      provide: SessionService,
      useValue: {
        state$,
        get state() {
          return state$.value;
        },
        refresh: async () => state$.value,
        recheck: async () => state$.value,
      },
    },
  ];
}
export async function loaded() {
  const store = TestBed.inject(TreatmentStore);
  await store.reload();
  return store;
}
export async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
