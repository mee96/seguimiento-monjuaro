import { TreatmentStore } from './treatment-store';
import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon, IconName } from '../../shared/icon';
import { ScreenHeader } from '../../shared/screen-header';

import { TreatmentStatus } from './treatment-status';
@Component({
  selector: 'app-register',
  imports: [TreatmentStatus, RouterLink, Icon, ScreenHeader],
  template: ` <app-screen-header heading="Registrar" texture="gradient" />
    <app-treatment-status />
    <div class="content">
      @for (row of rows; track row.name) {
        @if (row.url && (row.icon !== 'syringe' || store.known())) {
          <a [routerLink]="row.url">
            <app-icon [name]="row.icon" /><span
              ><strong>{{ row.name }}</strong
              >{{ row.line }}
              @if (row.icon !== 'syringe' && row.icon !== 'cal' && row.icon !== 'scale') {
                <small>Datos de ejemplo</small>
              }</span
            ><app-icon name="right" />
          </a>
        } @else {
          <p>
            <app-icon [name]="row.icon" /><span
              ><strong>{{ row.name }}</strong
              >Registro no disponible</span
            >
          </p>
        }
      }
    </div>`,
  styleUrl: './layout.scss',
  styles: `
    :host {
      display: block;
      background: var(--c-noche);
      color: white;
      min-height: 100%;
      border-radius: 0 0 var(--radius-section) var(--radius-section);
      --wave-opacity: 0.34;
    }
    a,
    p {
      display: flex;
      align-items: center;
      gap: var(--space-16);
      border-radius: var(--radius-tile);
      padding: var(--space-16);
      background: var(--c-noche-2);
      color: white;
      text-decoration: none;
    }
    a:first-child {
      background: var(--c-lima);
      color: var(--c-noche);
    }
    a:focus-visible {
      outline-color: var(--c-lima);
      box-shadow: none;
    }
    p {
      color: var(--c-texto-osc-2);
      background: transparent;
      border: 1px solid var(--c-texto-3);
    }
    small,
    strong {
      display: block;
    }
    strong {
      display: block;
      font-size: 1.25rem;
    }
    span {
      flex: 1;
    }
    app-icon:first-child {
      padding: var(--space-10);
      border-radius: 50%;
      background: var(--c-lavanda-suave);
      color: var(--c-noche);
    }
    a:first-child app-icon:first-child {
      background: var(--c-noche);
      color: var(--c-lima);
    }
    @container (width < 22rem) {
      a,
      p {
        flex-wrap: wrap;
        gap: var(--space-8);
      }
      span {
        flex-basis: 100%;
      }
      app-icon:last-child {
        display: none;
      }
    }
  `,
})
export class Register {
  protected readonly store = inject(TreatmentStore);
  protected readonly rows: { name: string; icon: IconName; line?: string; url?: string }[] = [
    {
      name: 'Inyección',
      icon: 'syringe',
      line: 'Fecha y hora reales, dosis, zona y lado.',
      url: '/registrar/inyeccion',
    },
    {
      name: 'Diario de hoy',
      icon: 'book',
      line: 'Cómo ha ido el día, por apartados.',
      url: '/diario',
    },
    {
      name: 'Calendario',
      icon: 'cal',
      line: 'Inyecciones hechas y previstas.',
      url: '/tratamiento',
    },
    {
      name: 'Peso',
      icon: 'scale',
      url: '/registrar/peso',
      line: 'Peso de la báscula y, si la tienes, bioimpedancia.',
    },
    {
      name: 'Medidas',
      icon: 'ruler',
      url: '/registrar/medidas',
      line: 'Una zona o varias, en centímetros.',
    },
  ];
}
