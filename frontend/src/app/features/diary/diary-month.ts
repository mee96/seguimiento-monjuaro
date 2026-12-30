import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { Icon } from '../../shared/icon';
import { CalendarCell, MonthGrid } from '../../shared/month-grid';
import { RecordStatus } from '../../shared/record-status';
import { difference, label, monthStart, shift } from '../treatment/dates';
import { TreatmentStore } from '../treatment/treatment-store';
import { dayInfo, Diary, sections, status, summary } from './diary';

import { TreatmentStatus } from '../treatment/treatment-status';
@Component({
  selector: 'app-diary-month',
  imports: [TreatmentStatus, Icon, MonthGrid, RecordStatus],
  templateUrl: './diary-month.html',
  styleUrl: './diary-month.scss',
})
export class DiaryMonth {
  readonly today = input.required<string>();
  readonly selected = input.required<string>();
  readonly entries = input.required<Diary>();
  readonly pick = output<string>();
  readonly openDay = output<string>();
  protected readonly store = inject(TreatmentStore);
  protected readonly month = linkedSignal(() => monthStart(this.selected()));
  protected readonly current = computed(() => this.month() === monthStart(this.today()));
  protected readonly start = computed(
    () => ((new Date(this.month() + 'T12:00Z').getUTCDay() + 6) % 7) + 1,
  );
  protected readonly label = label;
  protected readonly cleared = signal(false);
  protected readonly choice = computed(() => (this.cleared() ? undefined : this.selected()));
  private readonly injections = computed(() => this.store.items().filter((item) => item.record));
  protected readonly days = computed(() => {
    const first = this.month();
    return Array.from({ length: difference(monthStart(first, 1), first) }, (_, i): CalendarCell => {
      const day = shift(first, i);
      const today = day === this.today();
      const enabled = day <= this.today();
      const count = dayInfo(this.entries()[day] ?? {}).count;
      const filled = count === sections.length;
      const injection = enabled && this.injections().some((item) => item.day === day);
      const description = count ? count + ' de 7 apartados' : 'sin registrar';
      return {
        day,
        today,
        enabled,
        filled,
        name: [label(day), enabled && description, today && 'hoy', injection && 'día de inyección']
          .filter(Boolean)
          .join(', '),
        mark: !enabled ? '' : filled ? '✓' : count ? count + '/7' : '–',
        soft: count > 0 && !filled,
        mutedBorder: enabled && !count,
        border: enabled && !count ? 'dashed' : 'none',
        badge: injection ? 'syringe' : undefined,
      };
    });
  });
  protected readonly complete = computed(
    () => this.days().filter((d) => d.enabled && d.filled).length,
  );
  protected readonly total = computed(() => this.days().filter((d) => d.enabled).length);
  protected readonly details = computed(() => {
    const day = this.selected();
    const data = this.entries()[day] ?? {};
    return {
      count: dayInfo(data).count,
      times: this.injections()
        .filter((item) => item.day === day)
        .map((item) => item.time)
        .reverse()
        .join(', '),
      rows: sections.map((section) => {
        const entry = data[section.id] ?? {};
        return {
          ...section,
          pending: !!entry.pending,
          state: status(section, entry),
          description: summary(section, entry),
        } as const;
      }),
    };
  });
  protected move(delta: number) {
    const month = monthStart(this.month(), delta);
    if (month > this.today()) return;
    this.month.set(month);
    this.cleared.set(!this.current());
    if (this.current()) this.pick.emit(this.today());
  }
  protected choose(day: string) {
    if (day > this.today()) return;
    this.cleared.set(false);
    this.pick.emit(day);
  }
}
