import { Component, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { toAuthFailure } from '../core/auth/auth-failure';
import type { IdentityUser } from '../core/auth/identity';
import { SessionService } from '../core/auth/session.service';
import { SyncService } from '../core/sync/sync.service';
import { LeaveDialog } from '../shared/leave-dialog';
import { ScreenHeader } from '../shared/screen-header';

const again =
  'Por seguridad, primero cierra la sesión y vuelve a entrar. Después tienes unos minutos para borrar la cuenta.';

@Component({
  selector: 'app-account',
  imports: [ScreenHeader, LeaveDialog, RouterLink],
  template: `
    <app-screen-header heading="Tu cuenta" texture="gradient" />
    <div class="content">
      <section class="card">
        @if (user(); as user) {
          @if (user.name) {
            <p>{{ user.name }}</p>
          }
          <p>{{ user.email }}</p>
        }
        <p><a routerLink="/privacidad">Aviso de privacidad</a></p>
      </section>
      <section class="card">
        <h2>Borrar la cuenta</h2>
        <p>Se borran la cuenta y todos tus registros. No se puede deshacer.</p>
        <button type="button" [disabled]="busy()" (click)="remove()">Borrar mi cuenta</button>
        @if (error()) {
          <p role="alert">{{ error() }}</p>
        }
      </section>
    </div>
    <app-leave-dialog />
  `,
  styleUrl: './sign-in/sign-in.scss',
})
export class Account {
  private readonly session = inject(SessionService);
  private readonly sync = inject(SyncService);
  private readonly dialog = viewChild.required(LeaveDialog);
  protected readonly user = signal<IdentityUser | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  constructor() {
    this.session.user().then(
      (user) => this.user.set(user),
      () => undefined,
    );
  }

  protected async remove() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      if (!(await this.session.canDeleteAccount())) {
        this.error.set(again);
        return;
      }
      const sure = await this.dialog().ask(
        'Se borrarán tu cuenta y todos tus registros. No se puede deshacer.',
        'Borrar todo',
        'Conservar mi cuenta',
      );
      if (!sure) return;
      // Nothing is sent while the server deletes, and nothing is left on this device after it.
      await this.sync.beginSignOut();
      try {
        await this.session.deleteAccount(() => this.sync.finishSignOut({ discard: true }));
      } catch (error) {
        await this.sync.cancelSignOut();
        throw error;
      }
    } catch (error) {
      const { kind } = toAuthFailure(error);
      this.error.set(
        kind === 'sign-in-again'
          ? again
          : kind === 'network'
            ? 'No hay conexión con el servidor.'
            : 'No se ha podido borrar la cuenta. Inténtalo otra vez.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
