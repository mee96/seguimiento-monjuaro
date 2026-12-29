import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Blocked } from './record-store';

@Component({
  selector: 'app-blocked-notice',
  imports: [RouterLink],
  template: `<div role="alert">
    @if (reason() === 'conflict') {
      <p>Este registro tiene dos versiones. Elige una antes de guardar este cambio.</p>
      <a routerLink="/sincronizacion/conflictos">Elegir versión</a>
    } @else {
      <p>
        El servidor no ha aceptado un cambio anterior de este registro. Vuelve a intentarlo desde
        {{ area() }} antes de guardar este.
      </p>
    }
  </div>`,
})
export class BlockedNotice {
  readonly reason = input.required<Blocked['status']>();
  readonly area = input('Tratamiento');
}
