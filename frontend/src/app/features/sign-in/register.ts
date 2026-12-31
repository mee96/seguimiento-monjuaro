import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScreenHeader } from '../../shared/screen-header';
import { Entering } from './entering';

@Component({
  selector: 'app-register-account',
  imports: [ScreenHeader, RouterLink],
  templateUrl: './register.html',
  styleUrl: './sign-in.scss',
})
export class RegisterAccount extends Entering {
  protected register(name: string, email: string, password: string) {
    return this.run(() => this.session.register(name.trim(), email.trim(), password));
  }
}
