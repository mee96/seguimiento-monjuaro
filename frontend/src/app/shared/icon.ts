import { Component, input } from '@angular/core';

const paths = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  plus: 'M12 5v14M5 12h14',
  body: 'M12 3a2 2 0 1 1 0 4a2 2 0 1 1 0-4zM6 9.5h12M12 9.5V15M9 21l3-6 3 6',
  syringe:
    'M18 2l4 4M17 7l3-3M19 9l-9.5 9.5a2.1 2.1 0 0 1-3 0l-.5-.5a2.1 2.1 0 0 1 0-3L15.5 5.5M9 11l2 2M6.5 13.5l2 2M2 22l4.5-4.5M14 4l6 6',
  cloud: 'M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 9.5a4 4 0 0 1-1 8.5z',
  check: 'M5 12.5l4.5 4.5L19 7',
};
export type IconName = keyof typeof paths;
export const iconNames = Object.keys(paths) as IconName[];

@Component({
  selector: 'app-icon',
  template: `<svg
    viewBox="0 0 24 24"
    width="24"
    height="24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.9"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path [attr.d]="paths[name()]" />
  </svg>`,
  styles: ':host, svg { display: block; flex: none; }',
})
export class Icon {
  readonly name = input.required<IconName>();
  protected readonly paths = paths;
}
