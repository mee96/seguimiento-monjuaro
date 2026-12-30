import { Component, computed, inject } from '@angular/core';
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
  imports: [DiscardDialog, ScreenHeader, RouterLink, ReadStatus, SaveStatus],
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
  }

  protected readonly history = computed(() => groups(this.store.rows(), this.zone));
  protected readonly measurements = inject(MeasurementStore);
  protected readonly zones = computed(() => summaries(this.measurements.rows()));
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
