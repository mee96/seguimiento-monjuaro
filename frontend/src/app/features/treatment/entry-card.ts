import { Component, inject, input, output } from '@angular/core';
import { Entry, sides, sites } from './treatment';
import { label } from './dates';

import { SaveStatus } from '../../shared/sync-status';
import { TreatmentStore } from './treatment-store';
@Component({
  imports: [SaveStatus],
  selector: 'app-entry-card',
  template: ` @let item = entry();
    @if (item.record; as record) {
      <div>
        <h3>{{ date(item.day) }}, {{ item.time }}</h3>
        <p>{{ item.plan ? 'Prevista el ' + label(item.plan.plannedOn) : 'Sin fecha prevista' }}</p>
        @if (item.offset) {
          <small>{{ item.offset }}</small>
        }
      </div>
      <div>
        <strong>{{ record.doseMg.toLocaleString('es-ES') }} mg</strong>
        <p>{{ sites[record.site] }} {{ sides[record.side] }}</p>
      </div>
      <app-save-status [store]="store" [row]="record" table="administration" />
      @if (store.editable(record)) {
        <button type="button" class="secondary" (click)="open.emit(item)">Editar</button>
      }
    } @else if (item.plan) {
      <div>
        <h3>{{ date(item.day) }}</h3>
        <p>{{ item.day < today() ? 'Prevista, sin registrar' : 'Inyección prevista' }}</p>
      </div>
      <app-save-status [store]="store" [row]="item.plan" table="planned_dose" />
      @if (item.day < today() && store.editable(item.plan)) {
        <button type="button" class="secondary" (click)="open.emit(item)">
          Registrar con su fecha real
        </button>
      }
    }`,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-12);
      align-items: center;
      justify-content: space-between;
    }
    h3:first-letter {
      text-transform: uppercase;
    }
    p {
      color: var(--c-texto-2);
    }
    small {
      display: inline-block;
      background: var(--c-lavanda-suave);
      padding: var(--space-4) var(--space-8);
      border-radius: var(--radius-control);
      margin-top: var(--space-6);
    }
  `,
})
export class EntryCard {
  protected readonly store = inject(TreatmentStore);
  readonly entry = input.required<Entry>();
  readonly today = input.required<string>();
  readonly open = output<Entry>();
  protected readonly sites = sites;
  protected readonly sides = sides;
  protected readonly label = label;
  protected date(day: string) {
    return label(day, { weekday: 'long', day: 'numeric', month: 'short' }).replace(',', '');
  }
}
