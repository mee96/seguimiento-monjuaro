import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Icon } from '../../shared/icon';
import { MonthGrid } from '../../shared/month-grid';
import { ScreenHeader } from '../../shared/screen-header';
import { difference, label, monthStart, shift } from './dates';
import { EntryCard } from './entry-card';
import { calendarDay, Entry } from './treatment';
import { TreatmentStore } from './treatment-store';

import { SaveStatus, Discard, DiscardDialog } from '../../shared/sync-status';
import { TreatmentStatus } from './treatment-status';
@Component({
  selector: 'app-treatment',
  providers: [Discard],
  imports: [DiscardDialog, TreatmentStatus, SaveStatus, ScreenHeader, Icon, MonthGrid, EntryCard],
  templateUrl: './treatment-page.html',
  styleUrls: ['./layout.scss', './treatment-page.scss'],
})
export class TreatmentPage {
  private readonly router = inject(Router);
  protected readonly store = inject(TreatmentStore);
  protected readonly notice = this.router.currentNavigation()?.extras.info;
  protected readonly today = this.store.today();
  protected readonly current = computed(
    () =>
      this.store.forDay(this.today) ??
      this.store.prescriptions().find((rx) => rx.startsOn > this.today),
  );
  protected readonly groups = computed(() => {
    const others = this.store.prescriptions().filter((rx) => rx !== this.current());
    return [
      { title: 'Próximas pautas', items: others.filter((rx) => rx.startsOn > this.today) },
      { title: 'Pautas anteriores', items: others.filter((rx) => rx.startsOn <= this.today) },
    ];
  });
  protected prescription(mode: 'create' | 'replace' | 'edit', id?: string) {
    void this.router.navigateByUrl('/tratamiento/pauta', { info: { mode, id } });
  }
  protected dates() {
    void this.router.navigateByUrl('/tratamiento/fechas');
  }
  protected readonly month = signal(monthStart(this.today));
  protected readonly selected = signal<string | undefined>(undefined);
  protected readonly label = label;
  protected readonly start = computed(
    () => ((new Date(this.month() + 'T12:00Z').getUTCDay() + 6) % 7) + 1,
  );
  protected readonly days = computed(() => {
    const first = this.month();
    return Array.from({ length: difference(monthStart(first, 1), first) }, (_, i) =>
      calendarDay(shift(first, i), this.today, this.store.items()),
    );
  });
  protected readonly details = computed(() =>
    this.store.items().filter((item) => item.day === this.selected()),
  );
  protected readonly covered = computed(
    () => new Set(this.store.records().map((a) => a.plannedDoseId)),
  );
  protected readonly history = computed(() =>
    this.store.items().filter((item) => item.record || item.day < this.today),
  );
  protected move(delta: number) {
    this.month.update((day) => monthStart(day, delta));
    this.selected.set(undefined);
  }
  protected open(item: Entry) {
    void this.router.navigateByUrl('/registrar/inyeccion', {
      info: item.record ? { edit: item.record.id } : { plan: item.plan?.id },
    });
  }
}
