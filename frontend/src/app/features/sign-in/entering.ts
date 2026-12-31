import { Directive, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AuthFailure, AuthFailureKind } from '../../core/auth/auth-failure';
import { SessionService } from '../../core/auth/session.service';

const messages: Record<AuthFailureKind, string> = {
  'invalid-credentials': 'El correo o la contraseña no son correctos.',
  'email-in-use': 'Ya hay una cuenta con ese correo. Entra con ella o con Google.',
  'invalid-email': 'Escribe un correo válido.',
  'weak-password': 'La contraseña es demasiado fácil. Prueba con una más larga.',
  'not-allowed': 'Esa cuenta está bloqueada.',
  cancelled: 'No has terminado de entrar con Google. Inténtalo otra vez.',
  'sign-in-again': 'La sesión ha terminado. Vuelve a entrar.',
  'rate-limited': 'Demasiados intentos. Espera unos minutos y vuelve a probar.',
  'account-left':
    'Tus registros se han borrado, pero la cuenta no. Entra otra vez y vuelve a borrarla.',
  'device-left': 'Quedan cambios sin borrar en este dispositivo.',
  network: 'No hay conexión con el servidor.',
  unexpected: 'Algo ha fallado. Inténtalo otra vez.',
};

/** What the sign-in and the registration screens have in common. */
@Directive()
export abstract class Entering {
  protected readonly session = inject(SessionService);
  private readonly router = inject(Router);
  protected readonly state = toSignal(this.session.state$, { requireSync: true });
  protected readonly pending = signal(false);
  protected readonly visible = signal(false);
  protected readonly error = signal('');

  constructor() {
    effect(() => {
      const state = this.state();
      if (state === 'loading') return;
      const failure = this.session.takeFailure();
      if (state === 'ready') void this.router.navigateByUrl('/', { replaceUrl: true });
      else if (failure) this.error.set(messages[failure]);
    });
  }

  protected enterWithGoogle() {
    return this.run(() => this.session.signInWithGoogle());
  }

  protected async run(action: () => Promise<unknown>) {
    if (this.pending()) return;
    this.pending.set(true);
    this.error.set('');
    try {
      await action();
    } catch (error) {
      this.error.set(messages[error instanceof AuthFailure ? error.kind : 'unexpected']);
    } finally {
      // Also after leaving: the browser may bring this page back as it was.
      this.pending.set(false);
    }
  }
}
