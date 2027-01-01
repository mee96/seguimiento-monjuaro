import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { fromEvent, interval, merge } from 'rxjs';
import { RecordsService } from '../../core/sync/records.service';
import { daily, inRange, RangeMonths, weighIns } from './chart';
import { LineChart } from './line-chart';
import { Router, RouterLink } from '@angular/router';
import { ScreenHeader } from '../../shared/screen-header';
import { local, label } from '../../shared/dates';
import { MeasurementStore } from './measurement-store';
import { summaries, cm, change } from './measurements';
import { ReadStatus, SaveStatus, Discard, DiscardDialog } from '../../shared/sync-status';
import { WeightStore } from './weight-store';
import {
  weightDifference,
  groups,
  kg,
  dateOf,
  Reading,
  methods,
  decimal,
  estimates,
} from './weight';

@Component({
  selector: 'app-body',
  providers: [Discard],
  imports: [LineChart, DiscardDialog, ScreenHeader, RouterLink, ReadStatus, SaveStatus],
  templateUrl: './body-page.html',
  styleUrl: './body-page.scss',
})
export class BodyPage {
  protected readonly store = inject(WeightStore);
  protected readonly zone = this.store.zone();
  protected readonly info = inject(Router).currentNavigation()?.extras.info;
  constructor() {
    this.store.start();
    this.measurements.start();
    merge(interval(60000), fromEvent(document, 'visibilitychange'))
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.today.set(this.measurements.today()));
    inject(RecordsService)
      .sessionEnded$.pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.chosen.set(null);
        this.range.set(0);
      });
  }

  protected readonly history = computed(() => groups(this.store.rows(), this.zone));
  protected readonly measurements = inject(MeasurementStore);
  protected readonly zones = computed(() => summaries(this.measurements.rows()));
  protected readonly periods = [
    { months: 1, name: '1 mes' },
    { months: 3, name: '3 meses' },
    { months: 0, name: 'Todo' },
  ] as const;
  protected readonly range = signal<RangeMonths>(0);
  private readonly today = signal(this.measurements.today());
  protected readonly chosen = signal<string | null>(null);
  protected readonly areas = computed(() =>
    this.zones().map((z) => ({ ...z, ...daily(z.history) })),
  );
  protected readonly area = computed(() => {
    const areas = this.areas();
    return (
      areas.find((z) => z.id === this.chosen()) ??
      areas.find((z) => z.points.length >= 2) ??
      areas.find((z) => z.points.length) ??
      areas[0]
    );
  });
  protected readonly weights = computed(() => weighIns(this.store.rows(), this.zone));
  protected readonly visibleWeights = computed(() =>
    inRange(this.weights(), this.today(), this.range()),
  );
  protected readonly visibleMeasures = computed(() =>
    inRange(this.area().points, this.today(), this.range()),
  );
  protected readonly cm = cm;
  protected readonly change = change;
  protected readonly label = label;
  protected readonly kg = kg;
  protected readonly dateOf = dateOf;
  protected readonly methods = methods;

  protected readonly estimates = estimates;
  protected readonly decimal = decimal;
  protected timestamp(r: Reading) {
    const { day, time } = local(new Date(r.measuredAt), this.zone);
    return label(day, { dateStyle: 'long' }) + ' · ' + time;
  }
  protected readonly difference = weightDifference;
}
