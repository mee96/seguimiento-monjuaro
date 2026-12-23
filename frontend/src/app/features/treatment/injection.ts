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
import { ScreenHeader } from '../../shared/screen-header';
import { instants, label, local, shift } from './dates';
import { doseValue, Draft, nearest, openDates, sides, sites, validate } from './treatment';
import { TreatmentStore } from './treatment-store';

@Component({
  selector: 'app-injection',
  imports: [ScreenHeader],
  templateUrl: './injection.html',
  styleUrl: './injection.scss',
})
export class Injection {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('leave');
  private readonly store = inject(TreatmentStore);
  private readonly info = this.router.currentNavigation()?.extras.info as
    { edit?: string; plan?: string } | undefined;
  protected readonly original = this.store.records().find((a) => a.id === this.info?.edit);
  protected readonly rx = this.store.prescription;
  protected readonly prescribed = this.original?.prescribedDoseMg ?? this.rx.doseMg;
  private readonly zone = this.original?.administeredTz ?? this.store.zone();
  private readonly today = local(this.store.now(), this.zone).day;
  protected readonly days = Array.from({ length: 5 }, (_, i) => shift(this.today, i - 4));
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
  protected readonly other = signal(!!this.initial.day && !this.days.includes(this.initial.day));
  protected readonly changing = signal(!!this.original && this.original.doseMg !== this.prescribed);
  protected readonly reason = computed(() => {
    const dose = doseValue(this.draft().dose);
    return (dose !== null && dose !== this.prescribed) || !!this.draft().doseNote;
  });
  protected readonly repeated = computed(
    () => instants(this.draft().day, this.draft().time, this.zone).length === 2,
  );
  protected readonly errors = signal<Partial<Record<keyof Draft, string>>>({});
  protected manual = !!this.original || !!this.info?.plan;
  private submitted = false;
  private answer?: (leave: boolean) => void;

  private createDraft(): Draft {
    const a = this.original;
    const { day, time } = a ? local(new Date(a.administeredAt), this.zone) : { day: '', time: '' };
    const occurrence = a
      ? instants(day, time, this.zone).indexOf(Date.parse(a.administeredAt))
      : null;
    return {
      day,
      time,
      occurrence,
      plannedDoseId: a ? a.plannedDoseId : (this.info?.plan ?? null),
      dose: String(a?.doseMg ?? this.prescribed).replace('.', ','),
      doseNote: a?.doseNote ?? '',
      site: a?.site ?? null,
      side: a?.side ?? null,
      notes: a?.notes ?? '',
    };
  }

  protected patch(fields: Partial<Draft>) {
    if (fields.plannedDoseId !== undefined) this.manual = true;
    if (fields.day !== undefined && !this.manual)
      fields.plannedDoseId = nearest(fields.day, this.plans);
    if (fields.day !== undefined || fields.time !== undefined) fields.occurrence ??= null;
    this.draft.update((d) => ({ ...d, ...fields }));
    if (Object.keys(this.errors()).length) this.errors.set(this.check().errors);
  }

  protected now() {
    const instant = this.store.now();
    const { day, time } = local(instant, this.zone);
    this.other.set(!this.days.includes(day));
    this.patch({
      day,
      time,
      occurrence: instants(day, time, this.zone).indexOf(
        Math.floor(instant.getTime() / 60000) * 60000,
      ),
    });
  }
  private check() {
    return validate(this.draft(), this.zone, this.store.now(), this.prescribed, this.plans);
  }
  protected submit() {
    if (this.submitted) return;
    const { errors, moment, dose } = this.check();
    const d = this.draft();
    this.errors.set(errors);
    if (Object.keys(errors).length || !d.site || !d.side || dose === null) {
      afterNextRender(
        () => this.host.nativeElement.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
        { injector: this.injector },
      );
      return;
    }
    this.submitted = true;
    this.store.apply({
      id: this.original?.id ?? crypto.randomUUID(),
      prescriptionId: this.original?.prescriptionId ?? this.rx.id,
      plannedDoseId: d.plannedDoseId,
      administeredAt: new Date(moment).toISOString(),
      administeredTz: this.zone,
      doseMg: dose,
      prescribedDoseMg: this.prescribed,
      site: d.site,
      side: d.side,
      doseNote: d.doseNote,
      notes: d.notes,
    });
    void this.router.navigateByUrl('/tratamiento', { info: this.original ? 'edited' : 'added' });
  }
  canLeave() {
    if (
      this.submitted ||
      this.session.state !== 'ready' ||
      JSON.stringify(this.initial) === JSON.stringify(this.draft())
    )
      return true;
    const dialog = this.dialog().nativeElement;
    if (!dialog.open) dialog.showModal();
    return new Promise<boolean>((resolve) => {
      this.answer = resolve;
    });
  }
  protected decide(leave: boolean) {
    this.dialog().nativeElement.close();
    this.answer?.(leave);
  }
}
