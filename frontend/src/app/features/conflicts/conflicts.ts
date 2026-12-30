import { DiaryStore } from '../diary/diary-store';
import {
  Component,
  computed,
  inject,
  signal,
  viewChild,
  ElementRef,
  ChangeDetectorRef,
  effect,
  DestroyRef,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SyncService } from '../../core/sync/sync.service';
import { SyncConflict, SyncError } from '../../core/sync/sync-types';
import { ZONE } from '../../shared/clock';
import { LeaveDialog } from '../../shared/leave-dialog';
import { ScreenHeader } from '../../shared/screen-header';
import { label } from '../../shared/dates';
import { MeasurementStore } from '../body/measurement-store';
import { WeightStore } from '../body/weight-store';
import { TreatmentStore } from '../treatment/treatment-store';
import { compare, ReferenceLabel } from './comparison';

const changed = 'El registro ha vuelto a cambiar. Revisa las dos versiones otra vez.';
const resolved = 'Este registro ya estaba resuelto.';
const failure = 'No se ha podido aplicar tu elección. Vuelve a intentarlo.';

@Component({
  selector: 'app-conflicts',
  imports: [ScreenHeader, LeaveDialog],
  templateUrl: './conflicts.html',
  styleUrl: './conflicts.scss',
})
export class Conflicts {
  private readonly sync = inject(SyncService);
  private readonly zone = inject(ZONE);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly detector = inject(ChangeDetectorRef);
  private readonly dialog = viewChild.required(LeaveDialog);
  private readonly rows = signal<SyncConflict[] | null>(null);
  private readonly treatment = inject(TreatmentStore);
  private readonly measurements = inject(MeasurementStore);
  private readonly diary = inject(DiaryStore);
  private readonly weights = inject(WeightStore);
  // A referenced row may not be available offline. Keep its identity in that case.
  private readonly reference: ReferenceLabel = (key, id) => {
    if (key === 'day_id') {
      const date = this.diary.dateFor(id);
      return date ? label(date, { dateStyle: 'long' }) : 'Día sin identificar';
    }
    if (key === 'zone_id') return this.measurements.zoneName(id) ?? id;
    if (key === 'device_id') return this.weights.device(id)?.name ?? id;
    if (key === 'planned_dose_id') {
      const plan = this.treatment.plans.find((p) => p.id === id);
      return plan ? label(plan.plannedOn, { dateStyle: 'long' }) : id;
    }
    const rx = this.treatment.prescriptions().find((p) => p.id === id);
    return rx ? rx.medication + ' · ' + label(rx.startsOn, { dateStyle: 'long' }) : id;
  };
  protected readonly cards = computed(() =>
    this.rows()?.map((c) => compare(c, this.zone(), this.reference)),
  );
  protected readonly message = signal('');
  protected readonly busy = signal(new Set<string>());
  private asking?: SyncConflict;
  private generation = 0;
  private request = 0;
  private pending?: string;
  constructor() {
    this.treatment.start();
    this.diary.start();
    this.weights.start();
    this.measurements.start();
    effect(() => {
      if (this.sync.state().loaded) void this.refresh();
    });
    this.sync.sessionEnded$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.generation++;
      this.request++;
      this.asking = undefined;
      this.dialog().cancel();
      this.rows.set(null);
      this.message.set('');
      this.busy.set(new Set());
      this.pending = undefined;
    });
    inject(DestroyRef).onDestroy(() => {
      this.generation++;
      this.request++;
    });
  }
  private async refresh() {
    const ticket = ++this.request;
    try {
      const rows = await this.sync.conflicts();
      const pending = this.pending;
      const summary = pending ? await this.sync.pendingSummary() : [];
      if (ticket !== this.request) return;
      if (pending && !summary.some((e) => e.opId === pending && e.state === 'pending')) {
        this.pending = undefined;
        this.message.set(rows.some((c) => c.opId === pending) ? changed : '');
      }
      const open = this.asking;
      if (open && !rows.some((c) => c.opId === open.opId && c.rev === open.rev)) {
        this.dialog().cancel();
        this.asking = undefined;
        this.message.set(rows.some((c) => c.opId === open.opId) ? changed : resolved);
      }
      this.rows.set(rows);
    } catch {
      if (ticket === this.request) this.message.set(failure);
    }
  }
  protected async discard(c: SyncConflict) {
    if (this.asking || this.busy().has(c.opId)) return;
    this.asking = c;
    const yes = await this.dialog().ask(
      'Tu cambio se borrará de este dispositivo y no se podrá recuperar.',
      'Descartar mi cambio',
      'Volver',
    );
    if (this.asking !== c) return;
    this.asking = undefined;
    if (yes) await this.apply(c, false);
  }
  protected async apply(c: SyncConflict, mine: boolean) {
    if (this.busy().has(c.opId)) return;
    const generation = this.generation;
    const index = this.rows()?.findIndex((row) => row.opId === c.opId) ?? 0;
    this.busy.update((set) => new Set(set).add(c.opId));
    this.pending = undefined;
    this.message.set('');
    try {
      if (mine) await this.sync.resolveKeepMine(c.opId, c.rev);
      else await this.sync.resolveKeepServer(c.opId, c.rev);
      if (generation !== this.generation) return;
      if (mine) {
        this.pending = c.opId;
        this.message.set('Guardado en este dispositivo. Pendiente de enviar.');
      }
      await this.refresh();
      if (generation !== this.generation || this.asking) return;
      this.detector.detectChanges();
      const targets = this.host.nativeElement.querySelectorAll<HTMLElement>('[data-focus]');
      targets[Math.min(index, targets.length - 1)]?.focus();
    } catch (error) {
      if (generation !== this.generation) return;
      const code = error instanceof SyncError ? error.code : undefined;
      if (code === 'conflict-changed' || code === 'not-a-conflict') {
        this.message.set(code === 'conflict-changed' ? changed : resolved);
        await this.refresh();
      } else if (code === 'cannot-check-server') {
        this.message.set(
          'No se ha podido comprobar la versión del servidor. Inténtalo cuando tengas conexión.',
        );
      } else this.message.set(failure);
    } finally {
      if (generation === this.generation)
        this.busy.update((set) => {
          const next = new Set(set);
          next.delete(c.opId);
          return next;
        });
    }
  }
}
