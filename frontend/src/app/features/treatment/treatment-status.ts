import { Component, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Table, TreatmentStore } from './treatment-store';
import { Administration, PlannedDose, Prescription } from './treatment';

@Component({
  selector: 'app-treatment-status',
  imports: [RouterLink],
  template: `
    @if (store.loading()) {
      <p role="status">Cargando tus registros…</p>
    } @else {
      @switch (store.problem()) {
        @case ('offline') {
          <p role="status">Sin conexión. Puede que falten registros.</p>
        }
        @case ('error') {
          <p role="alert">No se han podido leer tus registros.</p>
          <button type="button" (click)="store.reload()">Reintentar</button>
        }
        @case ('needs-totp')
        @case ('needs-sign-in') {
          <a routerLink="/acceso">Vuelve a identificarte para ver tus registros.</a>
        }
      }
      @if (!store.known()) {
        <p>Hace falta conexión para leer tu pauta antes de registrar.</p>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
    }
    :host:empty {
      display: none;
    }
    a {
      color: inherit;
      text-decoration: underline;
    }
  `,
})
export class TreatmentStatus {
  protected readonly store = inject(TreatmentStore);
  constructor() {
    this.store.start();
  }
}

@Component({
  selector: 'app-save-status',
  template: `
    @switch (store.status(row())) {
      @case ('on-device') {
        <p>Guardado en este dispositivo. Pendiente de enviar.</p>
      }
      @case ('failed') {
        <p>El servidor no lo ha aceptado. Sigue guardado en este dispositivo.</p>
        <button type="button" [disabled]="busy()" (click)="retry()">Volver a intentar</button>
        @if (error()) {
          <p role="alert">No se ha podido volver a intentar.</p>
        }
      }
      @case ('conflict') {
        <p>Hay dos versiones de este registro.</p>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
      min-width: 0;
    }
    :host:empty {
      display: none;
    }
    button {
      max-width: 100%;
      white-space: normal;
    }
  `,
})
export class SaveStatus {
  readonly row = input.required<Prescription | Administration | PlannedDose>();
  readonly table = input.required<Table>();
  protected readonly store = inject(TreatmentStore);
  protected readonly busy = signal(false);
  protected readonly error = signal(false);
  protected async retry() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(false);
    try {
      await this.store.retry(this.table(), this.row().id);
    } catch {
      this.error.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
