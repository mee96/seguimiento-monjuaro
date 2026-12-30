import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  Injectable,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { SessionService } from '../core/auth/session.service';
import { SyncService } from '../core/sync/sync.service';
import { SyncError, SyncTable } from '../core/sync/sync-types';

@Injectable({ providedIn: 'root' })
export class SignOutNotice {
  readonly offline = signal(false);
}

const names: Record<SyncTable, string> = {
  profile: 'Perfil',
  programme: 'Programa',
  prescription: 'Pauta',
  planned_dose: 'Dosis prevista',
  administration: 'Inyección',
  device: 'Dispositivo',
  body_reading: 'Registro corporal',
  measurement_zone: 'Zona de medición',
  measurement_session: 'Sesión de medidas',
  measurement_value: 'Medida',
  diary_day: 'Día del diario',
  diary_section: 'Sección del diario',
  diary_symptom: 'Síntoma del diario',
};
const states = {
  pending: 'Pendiente de enviar',
  failed: 'El servidor no lo ha aceptado',
  conflict: 'Dos versiones, elige una',
};
const date = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
const time = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' });
const errors = {
  check: 'No se ha podido comprobar si quedan cambios sin enviar.',
  delete: 'No se han podido borrar los cambios. La sesión sigue abierta.',
  local: 'No se ha podido cerrar la sesión. Inténtalo otra vez.',
  deleted: 'Los cambios se han borrado, pero no se ha podido cerrar la sesión.',
};
type Action = 'start' | 'send' | 'stay' | 'choose' | 'delete' | 'retry';

@Component({
  selector: 'app-sign-out',
  templateUrl: './sign-out.html',
  styleUrls: ['../shared/leave-dialog.scss', './sign-out.scss'],
})
export class SignOut {
  private readonly session = inject(SessionService);
  private readonly sync = inject(SyncService);
  private readonly notice = inject(SignOutNotice);
  private readonly router = inject(Router);
  private readonly destroy = inject(DestroyRef);
  private readonly detector = inject(ChangeDetectorRef);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private holding = false;
  private finishing = false;
  protected readonly busy = signal(false);
  protected readonly failure = signal<keyof typeof errors | null>(null);
  protected readonly errors = errors;
  protected readonly confirming = signal(false);
  protected readonly matches = signal(false);
  protected changed = false;
  protected conflicts = false;
  protected items: { name: string; when: string; state: string }[] = [];

  constructor() {
    this.destroy.onDestroy(() => {
      if (this.holding && !this.finishing) void this.release().catch(() => undefined);
    });
  }

  protected confirm() {
    if (this.busy() || this.confirming()) return;
    this.confirming.set(true);
    this.focusDialog();
  }

  protected async run(action: Action) {
    if (this.busy() || (action === 'delete' && (!this.confirming() || !this.matches()))) return;
    this.busy.set(true);
    const previous = this.failure();
    this.failure.set(null);
    try {
      if (action === 'stay' || action === 'choose') {
        await this.release();
        this.closeDialog();
        if (action === 'choose') await this.router.navigateByUrl('/sincronizacion/conflictos');
        return;
      }
      if (action === 'delete') {
        await this.finish(true);
        return;
      }
      // A new save after a failed local sign-out needs its own review.
      if (action === 'retry' && previous === 'deleted' && this.sync.state().complete) {
        await this.signOutLocal(true);
        return;
      }
      if (this.session.state === 'signed-out' && !this.sync.userId) {
        await this.signOutLocal(false);
        return;
      }
      if (action === 'send') await this.release();
      if (action === 'send' || (this.session.state === 'ready' && this.sync.state().pending > 0)) {
        await this.send();
      }
      await this.review(false);
    } catch (error) {
      await this.fail('check', error);
    } finally {
      this.finishing = false;
      this.busy.set(false);
    }
  }

  private async finish(discard: boolean) {
    this.finishing = true;
    try {
      await this.sync.finishSignOut({ discard });
    } catch (error) {
      this.finishing = false;
      if (error instanceof SyncError && error.code === 'not-signing-out') {
        await this.release();
        await this.review(true);
      } else {
        await this.fail(discard ? 'delete' : 'check', error);
      }
      return;
    }
    await this.signOutLocal(discard);
  }

  private async signOutLocal(deleted: boolean) {
    try {
      const result = await this.session.signOutLocal();
      this.holding = false;
      this.notice.offline.set(!result.serverSignedOut);
      this.closeDialog();
    } catch (error) {
      await this.fail(deleted ? 'deleted' : 'local', error);
    }
  }

  private async fail(reason: keyof typeof errors, error: unknown) {
    if (error instanceof SyncError && error.code === 'closed') {
      // The previous session ended. Never cancel or sign out a replacement session.
      this.holding = false;
      this.closeDialog();
      return;
    }
    // An opening failure took no hold. Cancelling would itself retry the opening.
    if (!this.sync.state().loaded) this.holding = false;
    try {
      await this.release();
    } catch (releaseError) {
      if (releaseError instanceof SyncError && releaseError.code === 'closed') {
        this.holding = false;
        this.closeDialog();
        return;
      }
      // The store may still be unavailable. Keep the session open.
      reason = 'check';
    }
    this.closeDialog();
    this.failure.set(reason);
  }

  private async send() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.sync.flush(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 10000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async review(changed: boolean): Promise<void> {
    if (this.destroy.destroyed) return;
    this.holding = true;
    const list = await this.sync.beginSignOut();
    if (this.destroy.destroyed) return;
    if (!list.length) return this.finish(false);
    this.items = list.map(({ table, createdAt, state }) => ({
      name: names[table],
      when: date.format(createdAt) + ' a las ' + time.format(createdAt),
      state: states[state],
    }));
    this.conflicts = list.some((item) => item.state === 'conflict');
    this.changed = changed;
    this.confirming.set(false);
    this.matches.set(false);
    this.focusDialog();
  }

  private focusDialog() {
    this.detector.detectChanges();
    const modal = this.dialog().nativeElement;
    if (!modal.open) modal.showModal();
    this.heading().nativeElement.focus();
  }

  private closeDialog() {
    if (this.destroy.destroyed) return;
    const modal = this.dialog().nativeElement;
    if (modal.open) modal.close();
    this.items = [];
    this.confirming.set(false);
    this.matches.set(false);
  }

  private async release() {
    if (!this.holding) return;
    await this.sync.cancelSignOut();
    this.holding = false;
  }
}
