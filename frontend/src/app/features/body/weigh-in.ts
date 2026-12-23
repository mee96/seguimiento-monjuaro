import {
  Component,
  computed,
  inject,
  signal,
  viewChild,
  afterNextRender,
  ElementRef,
  Injector,
} from '@angular/core';
import { Router } from '@angular/router';
import { SessionService } from '../../core/auth/session.service';
import { ScreenHeader } from '../../shared/screen-header';
import { Moment } from '../../shared/moment';
import { LeaveDialog } from '../../shared/leave-dialog';
import { validateMoment } from '../../shared/dates';
import { WeightStore } from './weight-store';
import {
  draft,
  Draft,
  Errors,
  estimates,
  weight,
  kg,
  dateOf,
  decimal,
  validate,
  methods,
  scales,
} from './weight';

@Component({
  selector: 'app-weigh-in',
  imports: [ScreenHeader, Moment, LeaveDialog],
  templateUrl: './weigh-in.html',
  styleUrls: ['../../shared/form.scss', './weigh-in.scss'],
})
export class WeighIn {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dialog = viewChild.required(LeaveDialog);
  protected readonly store = inject(WeightStore);
  protected readonly zone = this.store.zone();
  private readonly info = this.router.currentNavigation()?.extras.info as
    { edit?: string } | undefined;
  protected readonly original = this.store.rows().find((r) => r.id === this.info?.edit);
  private readonly id = this.original?.id ?? crypto.randomUUID();
  private readonly initial = draft(this.zone, this.original);
  protected readonly fields = signal(this.initial);
  protected readonly errors = signal<Errors>({});
  protected readonly estimates = estimates;
  protected readonly methods = methods;
  protected readonly methodKeys = ['weight_only', 'bia'] as const;
  protected readonly scaleKeys = ['gym', 'none'] as const;
  protected estimate(key: (typeof estimates)[number]['key'], value: string) {
    this.patch({ [key]: value });
  }
  protected readonly scales = scales;
  protected readonly kg = kg;
  protected readonly dateOf = dateOf;
  protected readonly value = computed(() => weight(this.fields().weightKg));
  protected readonly previous = computed(() => {
    const now = this.store.now();
    const before = validateMoment(this.fields(), this.zone, now).moment ?? now.getTime();
    return this.store
      .rows()
      .slice()
      .reverse()
      .find((r) => !r.isHistorical && r.id !== this.id && Date.parse(r.measuredAt) < before);
  });
  private submitted = false;
  protected patch(change: Partial<Draft>) {
    if (change.day !== undefined || change.time !== undefined) change.occurrence ??= null;
    if (change.isRepeat) change.isHistorical = false;
    if (change.isHistorical) change.isRepeat = false;
    this.fields.update((d) => ({ ...d, ...change }));
    if (Object.keys(this.errors()).length) this.errors.set(this.check().errors);
  }
  protected step(delta: number) {
    const value = this.value();
    if (value !== null) this.patch({ weightKg: decimal((Math.round(value * 100) + delta) / 100) });
  }
  private check() {
    return validate(this.fields(), this.store.rows(), this.zone, this.store.now(), this.id);
  }
  protected submit() {
    if (this.submitted) return;
    const { errors, reading } = this.check();
    this.errors.set(errors);
    if (!reading) {
      afterNextRender(
        () => this.host.nativeElement.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
        { injector: this.injector },
      );
      return;
    }
    this.submitted = true;
    this.store.apply(reading);
    void this.router.navigateByUrl('/cuerpo', { info: this.original ? 'edited' : 'added' });
  }
  canLeave() {
    return (
      this.submitted ||
      this.session.state !== 'ready' ||
      JSON.stringify(this.initial) === JSON.stringify(this.fields()) ||
      this.dialog().ask()
    );
  }
}
