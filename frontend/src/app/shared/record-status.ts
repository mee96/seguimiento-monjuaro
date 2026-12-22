import { Component, input } from '@angular/core';
import { Icon } from './icon';

const labels = {
  empty: 'Sin registrar',
  usual: 'Como siempre',
  none: 'Sin síntomas',
  recorded: 'Registrado',
  conflict: 'Dos versiones, elige una',
};

@Component({
  selector: 'app-record-status',
  imports: [Icon],
  template: `
    <span [class]="status()">
      @if (status() === 'usual' || status() === 'none') {
        <app-icon name="check" />
      }
      {{ status() === 'recorded' && summary() ? summary() : labels[status()] }}
    </span>
    @if (pending()) {
      <span class="pending"><app-icon name="cloud" />Pendiente de enviar</span>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-6);
    }
    span {
      display: inline-flex;
      align-items: center;
      gap: var(--space-6);
      border-radius: var(--radius-pill);
      padding: var(--space-6) var(--space-12);
      font-size: 0.8125rem;
      line-height: 1.4;
      background: var(--c-lavanda-suave);
      color: var(--c-noche);
    }
    .empty {
      background: transparent;
      color: inherit;
      border: var(--status-border, 1.5px dashed var(--c-lavanda));
    }
    span:not(.pending, .conflict) {
      padding: var(--status-padding, var(--space-6) var(--space-12));
    }
    .recorded {
      background: var(--c-lima);
    }
    .pending,
    .conflict {
      background: var(--c-noche);
      color: var(--c-superficie);
    }
    .conflict {
      border: 1.5px solid var(--c-lima);
    }
  `,
})
export class RecordStatus {
  readonly status = input.required<keyof typeof labels>();
  readonly summary = input<string>();
  readonly pending = input(false);
  protected readonly labels = labels;
}
