import { Component, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { toAuthFailure } from '../core/auth/auth-failure';
import type { IdentityUser } from '../core/auth/identity';
import { SessionService } from '../core/auth/session.service';
import { SyncService } from '../core/sync/sync.service';
import { LeaveDialog } from '../shared/leave-dialog';
import { ScreenHeader } from '../shared/screen-header';
import { SignOut } from './sign-out';

const again =
  'Por seguridad, primero cierra la sesión y vuelve a entrar. Después tienes unos minutos para borrar la cuenta.';

@Component({
  selector: 'app-account',
  imports: [ScreenHeader, LeaveDialog, RouterLink, SignOut],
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
        <app-sign-out [inert]="busy()">Cerrar sesión</app-sign-out>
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
  /** The records are gone from the server, but not what this device keeps. */
  private deviceLeft = false;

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
      // The user on the screen is the one she confirms, whatever another tab does meanwhile.
      const user = this.user() ?? (await this.session.user());
      if (!user || !(await this.session.canDeleteAccount())) {
        this.error.set(again);
        return;
      }
      this.user.set(user);
      const sure =
        this.deviceLeft ||
        (await this.dialog().ask(
          'Se borrarán tu cuenta y todos tus registros. No se puede deshacer.',
          'Borrar todo',
          'Conservar mi cuenta',
        ));
      if (!sure) return;
      try {
        // Nothing is sent while the server deletes, and nothing is left on this device after it.
        await this.sync.beginSignOut();
        await this.session.deleteAccount(user.uid, () =>
          this.sync.finishSignOut({ discard: true }),
        );
      } catch (error) {
        this.deviceLeft ||= toAuthFailure(error).kind === 'device-left';
        // Once the records are gone, sending stays stopped: the changes have nowhere to go.
        if (!this.deviceLeft) await this.sync.cancelSignOut();
        throw error;
      }
    } catch (error) {
      const { kind } = toAuthFailure(error);
      this.error.set(
        this.deviceLeft
          ? 'Tus registros ya están borrados del servidor, pero quedan cambios sin enviar en este dispositivo. No cierres esta pantalla y pulsa otra vez «Borrar mi cuenta».'
          : kind === 'sign-in-again'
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
