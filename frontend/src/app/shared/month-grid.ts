import { Component, input, output } from '@angular/core';
import { Icon, IconName } from './icon';

export interface CalendarCell {
  day: string;
  name: string;
  today: boolean;
  enabled: boolean;
  mark: string;
  filled: boolean;
  border: string;
  soft?: boolean;
  mutedBorder?: boolean;
  badge?: IconName;
}

@Component({
  imports: [Icon],
  selector: 'app-month-grid',
  template: ` <div class="month">
    @for (name of weekdays; track name) {
      <strong aria-hidden="true">{{ name }}</strong>
    }
    @for (cell of days(); track cell.day; let first = $first) {
      <button
        type="button"
        [style.grid-column-start]="first ? start() : null"
        [disabled]="!cell.enabled"
        [class.filled]="cell.filled"
        [class.soft]="cell.soft"
        [class.muted]="cell.mutedBorder"
        [class.today]="cell.today"
        [style.border-style]="cell.border"
        [attr.aria-label]="
          cell.mark ? cell.name + ', ' + +cell.day.slice(-2) + ' ' + cell.mark : cell.name
        "
        [attr.aria-pressed]="selected() === cell.day"
        (click)="choose.emit(cell.day)"
      >
        <span>{{ +cell.day.slice(-2) }}</span><span class="full">{{ cell.name }}</span
        ><b>{{ cell.mark ? ' ' + cell.mark : '' }}</b>
        @if (cell.badge; as icon) {
          <app-icon [name]="icon" />
        }
      </button>
    }
  </div>`,
  styles: `
    :host {
      display: block;
      container-type: inline-size;
    }
    .month {
      display: grid;
      grid-template-columns: repeat(7, minmax(0, 1fr));
      gap: var(--space-6);
      text-align: center;
    }
    strong {
      color: var(--c-texto-2);
      padding-block: var(--space-6);
    }
    button {
      min-width: 0;
      min-height: 3.25rem;
      padding: 0;
      background: white;
      color: var(--c-noche);
      border: 2px solid var(--c-morado);
      border-radius: var(--space-12);
      font-weight: 700;
    }
    button:disabled {
      color: var(--c-texto-2);
      cursor: default;
    }
    button.soft {
      background: var(--c-lavanda-suave);
    }
    button.muted {
      border-color: var(--c-texto-3);
    }
    button:has(app-icon) {
      position: relative;
    }
    .month:has(app-icon) button {
      padding-block: 1.1rem var(--space-6);
    }
    app-icon {
      position: absolute;
      top: 0;
      right: 0;
      transform-origin: top right;
      scale: 0.58;
      background: var(--c-morado);
      color: white;
      border-radius: 50%;
      padding: 0.18rem;
    }
    button.filled {
      background: var(--c-lima);
    }
    button.today {
      outline: 2px solid var(--c-noche);
    }
    button[aria-pressed='true'] {
      box-shadow: inset 0 0 0 3px var(--c-morado);
    }
    button:focus-visible {
      outline: 3px solid var(--c-noche);
      outline-offset: 2px;
    }
    b {
      display: block;
      line-height: 1;
    }
    .full {
      display: none;
    }
    @container (width < 16rem) {
      .month {
        display: flex;
        flex-direction: column;
      }
      strong,
      button:disabled,
      span:first-child {
        display: none;
      }
      button {
        padding: var(--space-8);
      }
      .full {
        display: block;
      }
    }
    @media (width < 340px) {
      .month {
        display: flex;
        flex-direction: column;
      }
      strong,
      button:disabled,
      span:first-child {
        display: none;
      }
      button {
        padding: var(--space-8);
      }
      .full {
        display: block;
      }
    }
  `,
})
export class MonthGrid {
  protected readonly weekdays = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
  readonly days = input.required<CalendarCell[]>();
  readonly start = input.required<number>();
  readonly selected = input<string>();
  readonly choose = output<string>();
}
