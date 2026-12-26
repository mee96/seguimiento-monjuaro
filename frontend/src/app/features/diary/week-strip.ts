import { Component, computed, input, output } from '@angular/core';
import { Icon } from '../../shared/icon';
import { dateLabel, shortDay, week } from './dates';
import { dayInfo, type Diary } from './diary';
@Component({
  selector: 'app-week-strip',
  imports: [Icon],
  template: ` <div class="dark card">
    <button class="previous" aria-label="Semana anterior" (click)="move.emit(-7)">
      <app-icon name="left" />
    </button>
    <button
      class="next"
      aria-label="Semana siguiente"
      [disabled]="end() >= today()"
      (click)="move.emit(7)"
    >
      <app-icon name="right" />
    </button>
    <div class="days">
      @for (day of days(); track day.id) {
        <button
          [attr.aria-label]="day.label + ', ' + day.short + ' ' + day.number"
          [attr.aria-pressed]="day.id === selected()"
          [disabled]="day.id > today()"
          (click)="pick.emit(day.id)"
        >
          <small>{{ day.short }}&ngsp;</small><strong>{{ day.number }}</strong
          ><span [class]="day.mark"></span>
        </button>
      }
    </div>
  </div>`,
  styles: `
    :host {
      width: 100%;
      container-type: inline-size;
    }
    .card,
    .days,
    button {
      display: grid;
      align-items: center;
    }
    .card {
      grid-template-columns: auto auto 1fr;
      padding: var(--space-8);
      gap: var(--space-8);
    }
    .days {
      grid-template-columns: repeat(7, 1fr);
      grid-column: 3;
      grid-row: 1;
      gap: var(--space-4);
    }
    button {
      padding: var(--space-6) 0;
      background: transparent;
      color: inherit;
      justify-items: center;
      gap: var(--space-4);
    }
    button:not([aria-pressed]):enabled {
      background: var(--c-noche-2);
    }
    button[aria-pressed='true'] {
      background: var(--c-morado);
    }
    strong {
      font-size: 1.125rem;
    }
    span {
      width: 0.5rem;
      aspect-ratio: 1;
      border-radius: 50%;
      border: 1px solid currentColor;
    }
    .recorded {
      background: var(--c-lima);
      border-color: transparent;
    }
    .usual {
      background: var(--c-lavanda);
      border-color: transparent;
    }
    @container (width < 30rem) {
      .card {
        grid-template-columns: 1fr 1fr;
      }
      .days {
        grid-column: 1/-1;
        grid-row: 2;
      }
      .days button {
        min-width: 0;
      }
    }
    @container (width < 18rem) {
      .days {
        grid-template-columns: repeat(4, 1fr);
      }
    }
  `,
})
export class WeekStrip {
  readonly end = input.required<string>();
  readonly today = input.required<string>();
  readonly selected = input.required<string>();
  readonly entries = input.required<Diary>();
  readonly move = output<number>();
  readonly pick = output<string>();
  protected readonly days = computed(() =>
    week(this.end()).map((id) => {
      const { mark } = dayInfo(this.entries()[id] ?? {});
      const description =
        mark === 'empty'
          ? 'sin registros'
          : mark === 'usual'
            ? 'solo como siempre o sin síntomas'
            : 'con registros';
      return {
        id,
        short: shortDay(id),
        number: Number(id.slice(-2)),
        mark,
        label: dateLabel(id) + ', ' + description,
      };
    }),
  );
}
