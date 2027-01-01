import { Moment } from '../../shared/moment';
import { BlockedNotice } from '../../shared/blocked-notice';
import { LeaveDialog } from '../../shared/leave-dialog';
import { Component, computed, signal } from '@angular/core';
import { TreatmentForm } from './treatment-form';
import { ScreenHeader } from '../../shared/screen-header';
import { momentFields, label, local } from './dates';
import { doseValue, Draft, nearest, openDates, sides, sites, validate } from './treatment';

@Component({
  selector: 'app-injection',
  imports: [BlockedNotice, ScreenHeader, Moment, LeaveDialog],
  templateUrl: './injection.html',
  styleUrls: ['../../shared/form.scss', './layout.scss'],
})
export class Injection extends TreatmentForm {
  private readonly info = this.infoFromRoute as { edit?: string; plan?: string } | undefined;
  protected readonly original = this.store.records().find((a) => a.id === this.info?.edit);
  protected readonly zone = this.original?.administeredTz ?? this.store.zone();
  protected readonly plans = openDates(this.store.plans, this.store.records(), this.original?.id);
  protected readonly label = label;
  protected readonly sites = sites;
  protected readonly sides = sides;
  protected readonly siteKeys = Object.keys(sites) as (keyof typeof sites)[];
  protected readonly sideKeys = Object.keys(sides) as (keyof typeof sides)[];
  protected readonly previous = computed(() => {
    const before = this.original?.administeredAt;
    const last = this.store
      .records()
      .filter((a) => !before || a.administeredAt < before)
      .sort((a, b) => b.administeredAt.localeCompare(a.administeredAt))[0];
    if (!last) return '';
    const day = local(new Date(last.administeredAt), last.administeredTz).day;
    return (
      'La anterior fue en el ' +
      sites[last.site].toLowerCase() +
      ' ' +
      sides[last.side] +
      ', el ' +
      label(day) +
      '.'
    );
  });
  private readonly initial = this.createDraft();
  protected readonly draft = signal(this.initial);
  protected readonly rx = computed(() => this.resolve(this.draft()));
  protected readonly prescribed = computed(() => this.doseFor(this.draft()));
  private manualDose = !!this.original && this.original.doseMg !== this.original.prescribedDoseMg;
  protected readonly changing = signal(this.manualDose);
  private resolve(d: Draft) {
    if (
      this.original &&
      d.day === this.initial.day &&
      d.plannedDoseId === this.original.plannedDoseId
    )
      return this.store.prescriptions().find((rx) => rx.id === this.original?.prescriptionId);
    if (!d.plannedDoseId) return this.store.forDay(d.day);
    const plan = this.plans.find((p) => p.id === d.plannedDoseId);
    return this.store.prescriptions().find((rx) => rx.id === plan?.prescriptionId);
  }
  private doseFor(d: Draft) {
    const rx = this.resolve(d);
    return this.original && rx?.id === this.original.prescriptionId
      ? this.original.prescribedDoseMg
      : rx?.doseMg;
  }
  protected treatment() {
    void this.router.navigateByUrl('/tratamiento');
  }
  protected dates() {
    void this.router.navigateByUrl('/tratamiento/fechas');
  }

  protected readonly reason = computed(() => {
    const dose = doseValue(this.draft().dose);
    return (
      (dose !== null && this.prescribed() !== undefined && dose !== this.prescribed()) ||
      !!this.draft().doseNote
    );
  });
  protected readonly errors = signal<Partial<Record<keyof Draft, string>>>({});
  protected manual = !!this.original || !!this.info?.plan;

  private createDraft(): Draft {
    const a = this.original;
    const draft: Draft = {
      ...momentFields(a ? new Date(a.administeredAt) : undefined, this.zone),
      plannedDoseId: a ? a.plannedDoseId : (this.info?.plan ?? null),
      dose: a?.doseMg.toLocaleString('es-ES') ?? '',
      doseNote: a?.doseNote ?? '',
      site: a?.site ?? null,
      side: a?.side ?? null,
      notes: a?.notes ?? '',
    };
    if (!a) draft.dose = this.doseFor(draft)?.toLocaleString('es-ES') ?? '';
    return draft;
  }

  protected patch(fields: Partial<Draft>) {
    if (fields.plannedDoseId !== undefined) this.manual = true;
    if (fields.day !== undefined && !this.manual) {
      const current = this.store.forDay(fields.day);
      fields.plannedDoseId = current
        ? nearest(
            fields.day,
            this.plans.filter((plan) => plan.prescriptionId === current.id),
          )
        : null;
    }
    if (fields.day !== undefined || fields.time !== undefined) fields.occurrence ??= null;
    if (fields.dose !== undefined) this.manualDose = true;
    const draft = { ...this.draft(), ...fields };
    if (!this.original && !this.manualDose)
      draft.dose = this.doseFor(draft)?.toLocaleString('es-ES') ?? '';
    this.draft.set(draft);
    if (
      this.original &&
      this.prescribed() !== undefined &&
      doseValue(draft.dose) !== this.prescribed()
    )
      this.changing.set(true);
    if (Object.keys(this.errors()).length) this.errors.set(this.check().errors);
  }

  private check() {
    const available = openDates(this.store.plans, this.store.records(), this.original?.id);
    return validate(this.draft(), this.zone, this.store.now(), this.prescribed(), available);
  }
  protected submit() {
    if (this.submitted || this.saving()) return;
    if (this.failed()) return void this.persist();
    const { errors, moment, dose } = this.check();
    const d = this.draft();
    this.errors.set(errors);
    const rx = this.rx();
    const prescribed = this.prescribed();
    if (
      Object.keys(errors).length ||
      !d.site ||
      !d.side ||
      dose === null ||
      !rx ||
      prescribed === undefined
    ) {
      this.focusError();
      return;
    }
    void this.persist(
      this.store.injection(
        {
          id: this.original?.id ?? crypto.randomUUID(),
          prescriptionId: rx.id,
          plannedDoseId: d.plannedDoseId,
          administeredAt:
            this.original &&
            Math.floor(Date.parse(this.original.administeredAt) / 60000) === moment / 60000
              ? this.original.administeredAt
              : new Date(moment).toISOString(),
          administeredTz: this.zone,
          doseMg: dose,
          prescribedDoseMg: prescribed,
          site: d.site,
          side: d.side,
          doseNote: d.doseNote,
          notes: d.notes,
        },
        this.original,
      ),
    );
  }
  protected dirty() {
    return JSON.stringify(this.initial) !== JSON.stringify(this.draft());
  }
}
