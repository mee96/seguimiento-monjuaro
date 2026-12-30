import { Component, computed, input, output } from '@angular/core';
import { Icon } from '../../shared/icon';
import { RecordStatus } from '../../shared/record-status';
import { type Section, type Entry, status, summary } from './diary';
@Component({
  selector: 'app-section-tile',
  imports: [Icon, RecordStatus],
  template: `<button
    #tile
    [disabled]="blocked()"
    class="card"
    [class]="state()"
    [attr.aria-expanded]="expanded()"
    (click)="tileClick.emit(tile)"
  >
    <app-icon [name]="section().icon" />
    <strong>{{ section().name }}</strong>
    <app-record-status [status]="state()" [summary]="description()" [pending]="!!entry().pending" />
  </button>`,
  styles: `
    :host {
      display: grid;
      min-width: 0;
    }
    button {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      text-align: left;
      width: 100%;
      min-height: 7rem;
      gap: var(--space-6);
      border-radius: var(--radius-tile);
      padding: var(--space-12);
    }
    .empty {
      border: 2px dashed var(--c-lavanda);
      background: transparent;
    }
    .usual,
    .none {
      background: var(--c-lavanda-suave);
    }
    .recorded {
      background: var(--c-lima);
    }
    [aria-expanded='true'] {
      border: 2px solid var(--c-morado);
    }
    app-record-status,
    strong {
      max-width: 100%;
    }
    app-record-status {
      --status-padding: 0;
      --status-border: none;
    }
    strong {
      font-size: 1rem;
    }
  `,
})
export class SectionTile {
  readonly section = input.required<Section>();
  readonly entry = input.required<Entry>();
  readonly blocked = input(false);
  readonly expanded = input.required<boolean>();
  readonly tileClick = output<HTMLButtonElement>();
  protected readonly state = computed(() => status(this.section(), this.entry()));
  protected readonly description = computed(() => summary(this.section(), this.entry()));
}
