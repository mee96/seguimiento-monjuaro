import { Location } from '@angular/common';
import { Component, inject } from '@angular/core';
import { ScreenHeader } from '../shared/screen-header';

@Component({
  selector: 'app-privacy',
  imports: [ScreenHeader],
  template: `
    <app-screen-header heading="Privacidad" texture="gradient" />
    <div class="content">
      <section class="card">
        <h2>Qué se guarda</h2>
        <p>
          Tu nombre, tu correo y lo que apuntes: inyecciones, peso, medidas y diario. Son datos de
          salud. Solo se guardan para que tú los consultes.
        </p>
        <h2>Quién puede verlos</h2>
        <p>
          Ninguna otra cuenta puede ver los tuyos. Quien administra la app tiene acceso técnico a la
          base de datos. No se venden ni se usan para publicidad.
        </p>
        <h2>Dónde están</h2>
        <p>
          Los registros están en Supabase, en Irlanda. La cuenta (nombre, correo y contraseña
          cifrada) está en Firebase, de Google, que puede tratarla en Estados Unidos. Los cambios
          sin enviar se quedan en tu dispositivo.
        </p>
        <h2>Cómo borrarlos</h2>
        <p>
          En «Tu cuenta», abajo en Inicio, puedes borrar la cuenta y todos tus registros cuando
          quieras. Con eso retiras también el permiso para guardarlos. No se puede deshacer.
        </p>
        <h2>Qué es esta app</h2>
        <p>
          Es un proyecto personal y gratuito. No es una herramienta médica y no sustituye a tu
          médico. Para dudas sobre tus datos, escribe en
          <a href="https://github.com/mee96/seguimiento-monjuaro/issues" rel="noopener"
            >la página del proyecto</a
          >. Es pública: no pongas allí datos de salud.
        </p>
        <button type="button" (click)="location.back()">Volver</button>
      </section>
    </div>
  `,
  styleUrl: './sign-in/sign-in.scss',
})
export class Privacy {
  protected readonly location = inject(Location);
}
