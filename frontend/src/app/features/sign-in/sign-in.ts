import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  resource,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AuthFailure, AuthFailureKind } from '../../core/auth/auth-failure';
import { SessionService, TotpEnrolment } from '../../core/auth/session.service';
import { ScreenHeader } from '../../shared/screen-header';
import { SignOut, SignOutNotice } from '../sign-out';

const messages: Record<AuthFailureKind, string> = {
  'invalid-credentials': 'El correo o la contraseña no son correctos.',
  'invalid-code': 'El código no es válido o ha caducado. Prueba con el siguiente.',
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
  private readonly destroy = inject(DestroyRef);
  private readonly password = viewChild<ElementRef<HTMLInputElement>>('password');
  private readonly reveal = viewChild<ElementRef<HTMLButtonElement>>('reveal');
  private readonly digits = viewChild<ElementRef<HTMLInputElement>>('digits');
  protected readonly offline = inject(SignOutNotice).offline;
  protected readonly state = toSignal(this.session.state$, { requireSync: true });
  protected readonly factors = resource({
    params: () => {
      const state = this.state();
      return state === 'loading' || state === 'signed-out' ? undefined : state;
    },
    loader: () => this.session.listTotpFactors(),
  });
  protected readonly verified = computed(() =>
    this.factors.hasValue() ? this.factors.value() : [],
  );
  protected readonly setup = computed(
    () => this.state() === 'ready' || (this.state() === 'needs-totp' && !this.verified().length),
  );
  protected readonly steps = ['Móvil principal', 'Segundo dispositivo o gestor de contraseñas'];
  protected readonly selected = signal(0);
  protected readonly visible = signal(false);
  protected readonly manual = signal(false);
  protected readonly enrolment = signal<TotpEnrolment | null>(null);
  protected readonly pending = signal(false);
  protected readonly error = signal('');
  protected readonly code = signal('');
  protected email = '';
  private readonly completedHere = signal(false);

  constructor() {
    effect(() => this.reveal()?.nativeElement.focus());
    effect(() => {
      const state = this.state();
      this.clearForm();
      this.completedHere.set(false);
      this.selected.set(0);
      if (state !== 'signed-out') this.offline.set(false);
    });
    effect(() => {
      if (this.state() === 'ready' && this.verified().length >= 2 && !this.completedHere())
        this.enter();
    });
    this.destroy.onDestroy(() => this.clearForm());
  }

  private clearForm() {
    this.enrolment.set(null);
    this.manual.set(false);
    this.visible.set(false);
    this.code.set('');
    this.error.set('');
  }

  protected enter() {
    void this.router.navigateByUrl('/', { replaceUrl: true });
  }

  protected message(error: unknown) {
    return error instanceof AuthFailure ? messages[error.kind] : messages.unexpected;
  }

  protected updateCode(input: HTMLInputElement) {
    input.value = input.value.replace(/\D/g, '').slice(0, 6);
    this.code.set(input.value);
  }

  protected login(email: string, password: HTMLInputElement) {
    if (this.pending()) return;
    this.email = email;
    this.offline.set(false);
    const request = this.run(() => this.session.signIn(email, password.value));
    password.value = '';
    return request;
  }

  protected start() {
    const name = this.verified().some((f) => f.friendlyName === 'Móvil principal')
      ? 'Segundo dispositivo'
      : 'Móvil principal';
    return this.run(async () => {
      const state = this.state();
      const result = await this.session.enrolTotp(name);
      if (!this.destroy.destroyed && this.session.state === state) this.enrolment.set(result);
    });
  }

  protected verify() {
    const enrolment = this.enrolment();
    const id = enrolment?.factorId ?? this.verified()[this.selected()]?.id;
    if (!id || this.code().length !== 6) return;
    const second = !!enrolment && this.state() === 'ready';
    return this.run(async () => {
      const state = await this.session.verifyTotp(id, this.code());
      this.clearForm();
      // The second verification leaves the session ready, so refresh the list explicitly.
      if (second && state === 'ready' && !this.destroy.destroyed) {
        this.completedHere.set(true);
        this.factors.reload();
      }
    });
  }

  private async run(action: () => Promise<unknown>) {
    if (this.pending()) return;
    this.pending.set(true);
    this.error.set('');
    try {
      await action();
    } catch (error) {
      this.error.set(this.message(error));
      this.code.set('');
      (this.digits() ?? this.password())?.nativeElement.focus();
    } finally {
      this.pending.set(false);
    }
  }
}
