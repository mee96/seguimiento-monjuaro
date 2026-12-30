import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { SessionService } from '../../core/auth/session.service';
import { label } from '../../shared/dates';
import { LeaveDialog } from '../../shared/leave-dialog';
import { ScreenHeader } from '../../shared/screen-header';
import { Blocked, Save } from '../../shared/record-store';
import { ReadStatus } from '../../shared/sync-status';
import { BlockedNotice } from '../../shared/blocked-notice';
import { MeasurementStore } from './measurement-store';
import { check, cm, conflict, Entries, Measurement, summaries, ZoneId } from './measurements';
import { decimal } from './weight';

@Component({
  selector: 'app-measurement-form',
  imports: [ReadStatus, BlockedNotice, ScreenHeader, LeaveDialog],
  templateUrl: './measurement-form.html',
  styleUrls: ['../../shared/form.scss', '../treatment/layout.scss', '../treatment/options.scss'],
})
export class MeasurementForm {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dialog = viewChild.required(LeaveDialog);
  protected readonly store = inject(MeasurementStore);
  protected readonly label = label;
  protected readonly cm = cm;
  protected readonly day = signal('');
  protected readonly entries = signal<Entries>({});
  protected readonly historical = signal(false);
  protected readonly correcting = computed(() =>
    Object.values(this.entries()).some((e) => e.correction),
  );
  private readonly attempted = signal(false);
  private submitted = false;
  private validate() {
    return check(
      this.day(),
      this.store.today(),
      this.entries(),
      this.store.rows(),
      this.historical(),
    );
  }
  protected readonly errors = computed(() => this.validate().errors);
  protected readonly showErrors = this.attempted.asReadonly();
  private readonly zones = computed(() => summaries(this.store.rows()));
  protected readonly cards = computed(() => {
    const before = this.errors().day ? this.store.today() : this.day();
    return this.zones().map((zone) => {
      const entry = this.entries()[zone.id];
      const existing = zone.history.find((r) => r.measuredOn === this.day());
      const error = this.errors()[zone.id];
      return {
        ...zone,
        entry,
        existing,
        previous: zone.regular.find((r) => r.measuredOn < before),
        error:
          this.saving() || this.failed() || this.blocked()
            ? undefined
            : this.attempted() || error === conflict
              ? error
              : undefined,
      };
    });
  });
  constructor() {
    this.store.start();
    const info = this.router.currentNavigation()?.extras.info as { edit?: string } | undefined;
    const row = this.store.rows().find((r) => r.id === info?.edit);
    if (row && this.store.editable(row)) {
      this.day.set(row.measuredOn);
      this.correct(row);
    }
    this.initial = this.snapshot();
  }
  private readonly initial: string;
  private snapshot() {
    return JSON.stringify([this.day(), this.historical(), this.entries()]);
  }
  canLeave() {
    if (!this.submitted && this.saving() && this.session.state === 'ready') return false;
    return (
      this.submitted ||
      this.session.state !== 'ready' ||
      this.snapshot() === this.initial ||
      this.dialog().ask()
    );
  }
  private focus(selector: string) {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
  protected async changeDay(day: string, input: HTMLInputElement) {
    if (day === this.day()) return;
    if (this.correcting()) {
      input.value = this.day();
      if (
        !(await this.dialog().ask(
          'Se perderán solo las correcciones de este día.',
          'Cambiar de día',
        ))
      )
        return;
      const kept = { ...this.entries() };
      for (const [id, entry] of Object.entries(kept))
        if (entry.correction) delete kept[id as ZoneId];
      this.entries.set(kept);
    }
    this.day.set(day);
  }
  protected correct(row: Measurement) {
    const id = row.zoneId;
    this.entries.update((entries) => ({
      ...entries,
      [id]: { raw: entries[id]?.raw ?? decimal(row.valueCm), correction: row },
    }));
    this.focus('#' + id);
  }
  protected write(id: ZoneId, raw: string) {
    const next = { ...this.entries() };
    if (!raw && !next[id]?.correction) {
      delete next[id];
      if (this.errors()[id] === conflict) this.focus('#correct-' + id);
    } else next[id] = { ...next[id], raw };
    this.entries.set(next);
  }
  protected undo(id: ZoneId) {
    const next = { ...this.entries() };
    delete next[id];
    this.entries.set(next);
    this.focus('#correct-' + id);
  }
  protected readonly saving = signal(false);
  protected readonly failed = signal(false);
  protected readonly blocked = signal<Blocked['status'] | null>(null);
  private pending?: Save;
  protected async submit() {
    if (this.submitted || this.saving() || this.blocked() || !this.store.known()) return;
    if (!this.pending) {
      this.attempted.set(true);
      const { changes } = this.validate();
      if (!changes.length) {
        this.focus('[aria-invalid="true"], #empty');
        return;
      }
      this.pending = this.store.prepare(changes, this.entries());
    }
    this.saving.set(true);
    try {
      await this.pending();
    } catch (error) {
      if (error instanceof Blocked) this.blocked.set(error.status);
      else this.failed.set(true);
      this.saving.set(false);
      return;
    }
    this.submitted = true;
    void this.router.navigateByUrl('/cuerpo', { info: 'saved' });
  }
}
