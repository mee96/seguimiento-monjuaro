import { SyncService } from '../../core/sync/sync.service';
import { AppUpdates } from '../../app-updates';
import { Component, computed, inject, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SessionService } from '../../core/auth/session.service';
import { ScreenHeader } from '../../shared/screen-header';
import { label } from '../../shared/dates';
import { SignOut } from '../sign-out';
import { MeasurementStore } from '../body/measurement-store';
import { zones, change, cm } from '../body/measurements';
import { ReadStatus } from '../../shared/sync-status';
import { WeightStore } from '../body/weight-store';
import { dateOf, kg } from '../body/weight';
import { shortDay, TODAY } from '../diary/dates';
import { sections } from '../diary/diary';
import { DiaryStore } from '../diary/diary-store';
import { TreatmentStore } from '../treatment/treatment-store';
import { diaryWeek, measurementSummary, treatmentSummary, weightSummary } from './summaries';

import { TreatmentStatus } from '../treatment/treatment-status';
@Component({
  selector: 'app-home',
  imports: [ReadStatus, TreatmentStatus, RouterLink, ScreenHeader, SignOut],
  templateUrl: './home.html',
  styleUrls: ['../treatment/layout.scss', './home.scss'],
})
export class Home {
  protected readonly sync = inject(SyncService);
  protected readonly updates = inject(AppUpdates);
  private readonly session = inject(SessionService);
  protected readonly factors = resource({ loader: () => this.session.listTotpFactors() });
  protected readonly treatment = inject(TreatmentStore);
  protected readonly weights = inject(WeightStore);
  protected readonly zone = this.weights.zone();
  protected readonly today = inject(TODAY)();
  protected readonly month = label(this.today, { month: 'long' });
  protected readonly schedule = computed(() =>
    treatmentSummary(this.today, this.treatment.plans, this.treatment.records()),
  );
  protected readonly diary = inject(DiaryStore);
  protected readonly days = computed(() => diaryWeek(this.today, this.diary.entries()));
  protected readonly count = computed(() => this.days().at(-1)!.count);
  protected readonly total = sections.length;
  protected readonly areas = zones.length;
  protected readonly measurements = inject(MeasurementStore);
  protected readonly measures = computed(() =>
    this.measurements.known() ? measurementSummary(this.today, this.measurements.rows()) : null,
  );
  protected readonly weight = computed(() => weightSummary(this.weights.firsts()));
  constructor() {
    this.diary.start();
    this.weights.start();
    this.measurements.start();
  }
  protected readonly shortDay = shortDay;
  protected readonly label = label;
  protected readonly dateOf = dateOf;
  protected readonly kg = kg;
  protected readonly cm = cm;
  protected readonly change = change;
  protected fullDate(day: string) {
    return label(day, { weekday: 'long', day: 'numeric', month: 'long' });
  }
}
