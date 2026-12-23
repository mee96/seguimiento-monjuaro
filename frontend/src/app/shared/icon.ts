import { Component, input } from '@angular/core';

const paths = {
  cal: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4',
  scale: 'M4 4h16v16H4zM8 10a4 4 0 0 1 8 0M12 10l1.5-2.5',
  ruler: 'M3 17 17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2',
  moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  heart: 'M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z',
  flame: 'M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-4 2-6 2 1 3 2 3 4 1-3 1-6 1-9z',
  gut: 'M9 3v4a3 3 0 0 0 3 3h1a5 5 0 0 1 5 5v1a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5',
  drop: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  food: 'M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 0-3 2-3 5v5h3v8',
  pen: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',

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
