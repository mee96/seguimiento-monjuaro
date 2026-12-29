import {
  afterNextRender,
  signal,
  InjectionToken,
  Directive,
  ElementRef,
  inject,
  Injector,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { SessionService } from '../../core/auth/session.service';
import { LeaveDialog } from '../../shared/leave-dialog';
import { Blocked, Save } from '../../shared/record-store';
import { TreatmentStore } from './treatment-store';

export const EDIT_INFO = new InjectionToken<{ info: unknown }>('Treatment navigation');
@Directive()
export abstract class TreatmentForm {
  protected readonly router = inject(Router);
  protected readonly store = inject(TreatmentStore);
  private readonly session = inject(SessionService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly dialog = viewChild.required(LeaveDialog);
  protected readonly infoFromRoute =
    inject(EDIT_INFO, { optional: true })?.info ?? this.router.currentNavigation()?.extras.info;
  protected readonly saving = signal(false);
  protected readonly failed = signal(false);
  protected readonly blocked = signal<Blocked['status'] | null>(null);
  private pending?: Save;
  private complete?: () => void;
  protected async persist(save?: Save, complete?: () => void) {
    if (this.saving() || this.submitted || this.blocked()) return;
    this.pending ??= save;
    this.complete ??= complete;
    this.saving.set(true);
    try {
      await this.pending?.();
    } catch (error) {
      if (error instanceof Blocked) {
        this.failed.set(false);
        this.blocked.set(error.status);
      } else this.failed.set(true);
      this.saving.set(false);
      return;
    }
    const done = this.complete;
    const saved = !!this.pending;
    this.pending = undefined;
    this.complete = undefined;
    this.failed.set(false);
    this.saving.set(false);
    if (done) done();
    else {
      this.submitted = true;
      void this.router.navigateByUrl('/tratamiento', { info: saved ? 'saved' : undefined });
    }
  }
  protected submitted = false;
  protected abstract dirty(): boolean;
  canLeave() {
    if (this.saving() && this.session.state === 'ready') return false;
    return this.submitted || this.session.state !== 'ready' || !this.dirty() || this.dialog().ask();
  }
  protected focusError(scope = '') {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>(scope + ' [aria-invalid="true"]')
          ?.focus(),
      { injector: this.injector },
    );
  }
}
