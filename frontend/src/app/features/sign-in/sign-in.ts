import { Component, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScreenHeader } from '../../shared/screen-header';
import { Entering } from './entering';

@Component({
  selector: 'app-sign-in',
  imports: [ScreenHeader, RouterLink],
  templateUrl: './sign-in.html',
  styleUrl: './sign-in.scss',
})
export class SignIn extends Entering {
  protected readonly forgotten = signal(false);
  protected readonly sent = signal(false);
  /** What she had written, kept between the two forms. */
  protected readonly typed = signal('');

  protected enter(email: string, password: HTMLInputElement) {
    const value = password.value;
    password.value = '';
    return this.run(() => this.session.signInWithPassword(email.trim(), value));
  }

  protected forgot(forgotten: boolean, email: string) {
    this.typed.set(email);
    this.error.set('');
    this.sent.set(false);
    this.forgotten.set(forgotten);
  }

  protected reset(email: string) {
    this.sent.set(false);
    return this.run(async () => {
      await this.session.sendPasswordReset(email.trim());
      this.sent.set(true);
    });
  }
}
