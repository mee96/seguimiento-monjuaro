import { Component, computed, signal } from '@angular/core';
import { ScreenHeader } from '../../shared/screen-header';
import { BlockedNotice } from '../../shared/blocked-notice';
import { LeaveDialog } from '../../shared/leave-dialog';
import { label, local } from './dates';
import { generateDates, proposeDates } from './prescriptions';
import { SaveStatus, Discard, DiscardDialog } from '../../shared/sync-status';
import { PlannedDose } from './treatment';
import { TreatmentForm } from './treatment-form';

interface ReviewDay {
  day: string;
  checked: boolean;
  touched?: boolean;
}
const empty = { prescription: '', first: '', last: '' };
type Fields = typeof empty;

@Component({
  selector: 'app-planned-dates',
  providers: [Discard],
  imports: [DiscardDialog, BlockedNotice, SaveStatus, ScreenHeader, LeaveDialog],
  templateUrl: './planned-dates.html',
  styleUrls: ['../../shared/form.scss', './layout.scss', './options.scss'],
})
export class PlannedDates extends TreatmentForm {
  protected readonly toggled = signal(false);
  protected readonly added = signal(0);
  protected readonly forms = [
    { id: 'generated', title: 'Generar desde la pauta' },
    { id: 'manual', title: 'Añadir una fecha' },
  ] as const;
  protected readonly fields = { generated: { ...empty }, manual: { ...empty } };
  protected readonly errors: Record<string, Partial<Fields>> = { generated: {}, manual: {} };
  private readonly rows = signal<ReviewDay[]>([]);
  protected readonly review = computed(() =>
    this.rows().map((row) => ({ ...row, status: this.existing(row.day) })),
  );
  protected readonly checked = computed(() => this.review().filter((d) => d.checked && !d.status));
  protected readonly label = label;
  protected readonly plans = computed(() =>
    this.store.plans.map((plan) => {
      const covered = this.store.records().some((a) => a.plannedDoseId === plan.id);
      const cancelled = plan.status === 'cancelled';
      return {
        plan,
        covered,
        cancelled,
        status: covered
          ? 'Con inyección registrada'
          : cancelled
            ? 'Cancelada'
            : plan.plannedOn < this.store.today()
              ? 'Prevista, sin registrar'
              : 'Prevista',
      };
    }),
  );
  /** What the app filled in for her. Nothing is stored until she saves it. */
  protected readonly proposed = signal(false);
  private untouched = '';
  constructor() {
    super();
    const rx = this.store.current();
    const recorded = this.store
      .records()
      .map((a) => local(new Date(a.administeredAt), a.administeredTz).day);
    const dates =
      rx && this.store.editable(rx) && !this.store.upcoming()
        ? proposeDates(rx, this.store.today(), recorded)
        : null;
    if (rx && dates) {
      this.fields.generated = { prescription: rx.id, ...dates };
      this.showReview(generateDates(rx, dates.first, dates.last).days);
      this.proposed.set(true);
    }
    this.untouched = JSON.stringify(this.fields);
  }
  private showReview(days: string[]) {
    this.rows.set(days.map((day) => ({ day, checked: !this.existing(day) })));
  }
  protected dirty() {
    return JSON.stringify(this.fields) !== this.untouched || this.rows().some((d) => d.touched);
  }
  protected patch(id: keyof typeof this.fields, key: keyof Fields, value: string) {
    this.toggled.set(false);
    this.added.set(0);
    this.fields[id][key] = value;
    this.errors[id] = {};
    if (id === 'generated') {
      this.rows.set([]);
      this.proposed.set(false);
    }
  }
  protected toggle(day: ReviewDay) {
    this.rows.update((days) =>
      days.map((d) => (d.day === day.day ? { ...d, checked: !d.checked, touched: true } : d)),
    );
  }
  protected prescription(id: string) {
    return this.store.prescriptions().find((rx) => rx.id === id);
  }
  private existing(day: string) {
    const plan = this.store.plans.find((p) => p.plannedOn === day);
    return plan ? (plan.status === 'cancelled' ? 'Cancelada' : 'Ya prevista') : undefined;
  }
  private blockedPrescription(id: string) {
    const rx = this.prescription(id);
    const status = rx && this.store.status(rx);
    if (status === 'failed' || status === 'conflict') this.blocked.set(status);
    return this.blocked();
  }
  protected submit(id: keyof typeof this.fields) {
    if (this.saving() || this.failed()) return;
    const { prescription, first, last } = this.fields[id];
    if (this.blockedPrescription(prescription)) return;
    const rx = this.prescription(prescription);
    const { days, errors } = generateDates(rx, first, id === 'manual' ? first : last);
    this.errors[id] = errors;
    if (rx && days.length) {
      if (id === 'generated') {
        this.showReview(days);
        return;
      }
      const save = this.store.addDates(rx, days, 'manual');
      if (save) {
        void this.persist(save, () => {
          this.added.set(1);
          this.fields.manual = { ...empty };
          this.rows.update((rows) =>
            rows.map((row) => (row.day === first ? { ...row, checked: false } : row)),
          );
        });
        return;
      }
      errors.first = this.existing(first);
    }
    this.focusError('#' + id);
  }
  protected add() {
    if (this.blockedPrescription(this.fields.generated.prescription)) return;
    const rx = this.prescription(this.fields.generated.prescription);
    const count = this.checked().length;
    if (!rx || !count || this.saving() || this.failed()) return;
    const save = this.store.addDates(
      rx,
      this.checked().map((d) => d.day),
      'generated',
    );
    if (save)
      void this.persist(save, () => {
        this.added.set(count);
        this.fields.generated = { ...empty };
        this.rows.set([]);
        this.proposed.set(false);
        this.untouched = JSON.stringify({ generated: empty, manual: empty });
      });
  }
  protected changeStatus(plan: PlannedDose) {
    if (this.saving() || this.failed()) return;
    const save = this.store.toggle(plan);
    if (save)
      void this.persist(save, () => {
        this.added.set(0);
        this.toggled.set(true);
      });
  }
}
