import { Component, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AuthFailure, AuthFailureKind } from '../../core/auth/auth-failure';
import { SessionService } from '../../core/auth/session.service';
import { ScreenHeader } from '../../shared/screen-header';
import { SignOut, SignOutNotice } from '../sign-out';

const messages: Record<AuthFailureKind, string> = {
  'not-allowed': 'Esa cuenta de Google no tiene acceso. Prueba con otra.',
  cancelled: 'No has terminado de entrar con Google. Inténtalo otra vez.',
  'rate-limited': 'Demasiados intentos. Espera unos minutos y vuelve a probar.',
  network: 'No hay conexión con el servidor.',
  unexpected: 'Algo ha fallado. Inténtalo otra vez.',
};

@Component({
  selector: 'app-sign-in',
  imports: [ScreenHeader, SignOut],
  templateUrl: './sign-in.html',
  styleUrl: './sign-in.scss',
})
export class SignIn {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  protected readonly offline = inject(SignOutNotice).offline;
  protected readonly state = toSignal(this.session.state$, { requireSync: true });
  protected readonly pending = signal(false);
  protected readonly error = signal('');

  constructor() {
    effect(() => {
      const state = this.state();
      if (state === 'loading') return;
      const failure = this.session.takeSignInFailure();
      if (state === 'ready') void this.router.navigateByUrl('/', { replaceUrl: true });
      else if (failure) this.error.set(messages[failure]);
      if (state !== 'signed-out') this.offline.set(false);
    });
  }

  protected async enter() {
    if (this.pending()) return;
    this.pending.set(true);
    this.error.set('');
    this.offline.set(false);
    try {
      await this.session.signInWithGoogle();
    } catch (error) {
      this.error.set(messages[error instanceof AuthFailure ? error.kind : 'unexpected']);
    } finally {
      // Also after leaving: the browser may bring this page back as it was.
      this.pending.set(false);
    }
  }
}
