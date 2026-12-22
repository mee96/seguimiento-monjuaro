import { Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { ScreenHeader } from '../shared/screen-header';

@Component({
  selector: 'app-placeholder',
  imports: [ScreenHeader],
  template: `
    <app-screen-header [heading]="title" [texture]="title === 'Inicio' ? 'gradient' : 'checks'" />
    <div class="content"><p class="card">Pantalla en preparación.</p></div>
  `,
})
export class Placeholder {
  protected readonly title = inject(ActivatedRoute).snapshot.title ?? '';
}
