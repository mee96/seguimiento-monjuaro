import { Component, inject, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SessionService } from '../core/auth/session.service';
import { ScreenHeader } from '../shared/screen-header';
import { SignOut } from './sign-out';

@Component({
  selector: 'app-home',
  imports: [RouterLink, ScreenHeader, SignOut],
  template: ` <app-screen-header heading="Inicio" texture="gradient" />
    <div class="content">
      @if (factors.hasValue() && factors.value().length === 1) {
        <section class="card">
          <h2>Falta tu segundo código</h2>
          <p>Sin él, si pierdes el primero no podrás entrar.</p>
          <a routerLink="/acceso">Dar de alta el segundo código</a>
        </section>
      }
      <app-sign-out>Cerrar sesión</app-sign-out>
    </div>`,
  styles:
    'section {display:grid; gap:var(--space-12)} a {color:var(--c-noche-2);font-weight:700} app-sign-out {justify-self:start}',
})
export class Home {
  private readonly session = inject(SessionService);
  protected readonly factors = resource({ loader: () => this.session.listTotpFactors() });
}
