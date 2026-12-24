import { Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ScreenHeader } from '../../shared/screen-header';
import { local, label } from '../../shared/dates';
import { MeasurementStore } from './measurement-store';
import { summaries, cm, change } from './measurements';
import { WeightStore } from './weight-store';
import { groups, kg, dateOf, Reading, methods, scales, decimal, estimates } from './weight';

@Component({
  selector: 'app-body',
  imports: [ScreenHeader, RouterLink],
  templateUrl: './body-page.html',
  styleUrl: './body-page.scss',
})
export class BodyPage {
  private readonly store = inject(WeightStore);
  protected readonly zone = this.store.zone();
  protected readonly info = inject(Router).currentNavigation()?.extras.info;
  protected readonly base = this.store.firsts()[0];
  protected readonly latest = this.store.firsts().at(-1);
  protected readonly history = groups(this.store.rows(), this.zone);
  protected readonly zones = summaries(inject(MeasurementStore).rows());
  protected readonly cm = cm;
  protected readonly change = change;
  protected readonly label = label;
  protected readonly kg = kg;
  protected readonly dateOf = dateOf;
  protected readonly methods = methods;
  protected readonly scales = scales;
  protected readonly estimates = estimates;
  protected readonly decimal = decimal;
  protected timestamp(r: Reading) {
    const { day, time } = local(new Date(r.measuredAt), this.zone);
    return label(day, { dateStyle: 'long' }) + ' · ' + time;
  }
  protected difference(latest: Reading, base: Reading) {
    const delta = Math.round(latest.weightKg * 100) - Math.round(base.weightKg * 100);
    return (delta < 0 ? '−' : delta > 0 ? '+' : '') + kg(Math.abs(delta) / 100);
  }
}
