import { Component, computed, inject, input, output, signal, OnInit } from '@angular/core';
import { instants, label, local, MomentFields, momentFields, shift } from './dates';
import { NOW } from './clock';
@Component({
  selector: 'app-moment',
  templateUrl: './moment.html',
  styleUrl: './form.scss',
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-12);
    }
    .time {
      column-gap: var(--space-28);
    }
    input:focus-within {
      outline: 3px solid var(--c-noche);
      outline-offset: 3px;
      box-shadow: 0 0 0 3px var(--c-superficie);
    }
  `,
})
export class Moment implements OnInit {
  readonly fields = input.required<MomentFields>();
  readonly errors = input.required<Partial<Record<keyof MomentFields, string>>>();
  readonly zone = input.required<string>();
  readonly changed = output<Partial<MomentFields>>();
  private readonly clock = inject(NOW);
  protected readonly label = label;
  protected readonly other = signal(false);
  protected readonly days = computed(() => {
    const today = local(this.clock(), this.zone()).day;
    return Array.from({ length: 5 }, (_, i) => shift(today, i - 4));
  });
  protected readonly repeated = computed(
    () => instants(this.fields().day, this.fields().time, this.zone()).length === 2,
  );
  ngOnInit() {
    const day = this.fields().day;
    this.other.set(!!day && !this.days().includes(day));
  }
  protected now() {
    const fields = momentFields(this.clock(), this.zone());
    this.other.set(!this.days().includes(fields.day));
    this.changed.emit(fields);
  }
}
