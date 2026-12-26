import { afterNextRender, Directive, ElementRef, inject, Injector, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { SessionService } from '../../core/auth/session.service';
import { LeaveDialog } from '../../shared/leave-dialog';
import { TreatmentStore } from './treatment-store';

@Directive()
export abstract class TreatmentForm {
  protected readonly router = inject(Router);
  protected readonly store = inject(TreatmentStore);
  private readonly session = inject(SessionService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly dialog = viewChild.required(LeaveDialog);
  protected submitted = false;
  protected abstract dirty(): boolean;
  canLeave() {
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
