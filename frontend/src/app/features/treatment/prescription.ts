import { Component, computed, signal } from '@angular/core';
import { ScreenHeader } from '../../shared/screen-header';
import { BlockedNotice } from '../../shared/blocked-notice';
import { LeaveDialog } from '../../shared/leave-dialog';
import { label } from './dates';
import { Change, Decision, PrescriptionFields, validDay } from './prescriptions';
import { TreatmentForm } from './treatment-form';

@Component({
  selector: 'app-prescription',
  imports: [BlockedNotice, ScreenHeader, LeaveDialog],
  templateUrl: './prescription.html',
  styleUrls: ['../../shared/form.scss', './layout.scss', './options.scss'],
})
export class PrescriptionForm extends TreatmentForm {
  protected readonly label = label;
  protected readonly change = this.getChange();
  private getChange(): Change {
    const info = this.infoFromRoute as { mode?: string; id?: string } | undefined;
    const previous = this.store.prescriptions().find((p) => p.id === info?.id);
    return previous && (info?.mode === 'edit' || info?.mode === 'replace')
      ? { mode: info.mode, previous }
      : { mode: 'create' };
  }
  private readonly editing = this.change.mode === 'edit' ? this.change.previous : undefined;
  private readonly initial: PrescriptionFields = {
    medication: this.editing?.medication ?? '',
    doseMg: this.editing?.doseMg.toLocaleString('es-ES') ?? '',
    intervalDays: this.editing?.intervalDays.toString() ?? '',
    startsOn: this.editing?.startsOn ?? '',
    endsOn: this.editing?.endsOn ?? '',
    prescribedBy: this.editing?.prescribedBy ?? '',
    notes: this.editing?.notes ?? '',
  };
  protected readonly draft = signal(this.initial);
  protected readonly errors = signal<Partial<PrescriptionFields & { decision: string }>>({});
  protected readonly decision = signal<Decision | undefined>(undefined);
  private readonly opening = this.store.plans;
  protected readonly replacement = computed(() => {
    const start = this.draft().startsOn;
    if (
      this.change.mode !== 'replace' ||
      !validDay(start) ||
      start <= this.change.previous.startsOn
    )
      return null;
    return this.store.replacement(this.change.previous, start, this.opening);
  });
  protected readonly groups: {
    key: keyof PrescriptionFields;
    text: string;
    inputMode?: string;
    type?: string;
  }[][] = [
    [
      { key: 'medication', text: 'Medicamento' },
      { key: 'doseMg', text: 'Dosis (mg)', inputMode: 'decimal' },
      { key: 'intervalDays', text: 'Cada cuántos días', inputMode: 'numeric' },
    ],
    [
      { key: 'startsOn', text: 'Desde', type: 'date' },
      { key: 'endsOn', text: 'Hasta (opcional)', type: 'date' },
      { key: 'prescribedBy', text: 'Quién la indicó (opcional)' },
    ],
  ];
  protected patch(key: keyof PrescriptionFields, value: string) {
    this.draft.update((d) => ({ ...d, [key]: value }));
    if (key === 'startsOn') this.decision.set(undefined);
    this.errors.set({});
  }
  protected choose(decision: Decision) {
    this.decision.set(decision);
    this.errors.update((errors) => ({ ...errors, decision: undefined }));
  }
  protected dirty() {
    return JSON.stringify(this.initial) !== JSON.stringify(this.draft());
  }
  protected submit() {
    if (this.submitted || this.saving()) return;
    if (this.failed()) return void this.persist();
    const { errors, save } = this.store.preparePrescription(
      this.draft(),
      this.change,
      this.decision(),
      this.opening,
    );
    this.errors.set(errors);
    if (Object.keys(errors).length) {
      this.focusError();
      return;
    }
    void this.persist(save);
  }
}
