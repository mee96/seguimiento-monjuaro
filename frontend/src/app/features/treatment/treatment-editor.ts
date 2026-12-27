import { EDIT_INFO } from './treatment-form';
import { Component, inject, viewChild, forwardRef } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Injection } from './injection';
import { PrescriptionForm } from './prescription';
import { PlannedDates } from './planned-dates';
import { TreatmentStatus } from './treatment-status';
import { TreatmentStore } from './treatment-store';

@Component({
  selector: 'app-treatment-editor',
  providers: [{ provide: EDIT_INFO, useExisting: forwardRef(() => TreatmentEditor) }],
  imports: [TreatmentStatus, Injection, PrescriptionForm, PlannedDates],
  template: `
    <app-treatment-status />
    @if (store.known()) {
      @switch (path) {
        @case ('tratamiento/pauta') {
          <app-prescription #form />
        }
        @case ('registrar/inyeccion') {
          <app-injection #form />
        }
        @case ('tratamiento/fechas') {
          <app-planned-dates #form />
        }
      }
    }
  `,
})
export class TreatmentEditor {
  readonly info = inject(Router).currentNavigation()?.extras.info;
  protected readonly store = inject(TreatmentStore);
  protected readonly path = inject(ActivatedRoute).snapshot.routeConfig?.path;

  private readonly form = viewChild<Injection | PrescriptionForm | PlannedDates>('form');
  canLeave() {
    return this.form()?.canLeave() ?? true;
  }
}
