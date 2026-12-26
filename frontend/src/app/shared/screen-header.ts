import { Component, input } from '@angular/core';

@Component({
  selector: 'app-screen-header',
  templateUrl: './screen-header.html',
  styleUrl: './screen-header.scss',
})
export class ScreenHeader {
  readonly moving = input(false);
  readonly heading = input.required<string>();
  readonly subtitle = input<string>();
  readonly texture = input.required<'gradient' | 'checks'>();
}
