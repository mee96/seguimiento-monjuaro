import { Component, Injectable, inject, signal } from '@angular/core';
import { SessionService } from '../core/auth/session.service';

@Injectable({ providedIn: 'root' })
export class SignOutNotice {
  readonly offline = signal(false);
}

@Component({
  selector: 'app-sign-out',
  template: `
    <button type="button" class="secondary" [disabled]="pending()" (click)="close()">
      <ng-content />
    </button>
    @if (failed()) {
      <p role="alert">No se ha podido cerrar la sesión. Inténtalo otra vez.</p>
    }
  `,
  styles: 'button {width:100%} p {margin-top:var(--space-12)}',
})
export class SignOut {
  private readonly session = inject(SessionService);
  private readonly notice = inject(SignOutNotice);
  protected readonly pending = signal(false);
  protected readonly failed = signal(false);
  protected async close() {
    if (this.pending()) return;
    this.pending.set(true);
    this.failed.set(false);
    try {
      const result = await this.session.signOutLocal();
      this.notice.offline.set(!result.serverSignedOut);
    } catch {
      this.failed.set(true);
    } finally {
      this.pending.set(false);
    }
  }
}
