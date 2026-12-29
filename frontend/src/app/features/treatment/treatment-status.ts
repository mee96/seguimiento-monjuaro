import { Component, inject } from '@angular/core';
import { TreatmentStore } from './treatment-store';
import { ReadStatus } from '../../shared/sync-status';
@Component({
  selector: 'app-treatment-status',
  imports: [ReadStatus],
  template: `
    <app-read-status [store]="store" />
    @if (!store.loading() && !store.known()) {
      <p>Hace falta conexión para leer tu pauta antes de registrar.</p>
    }
  `,
  styles: ':host {display:block;overflow-wrap:anywhere;}',
})
export class TreatmentStatus {
  protected readonly store = inject(TreatmentStore);
  constructor() {
    this.store.start();
  }
}
