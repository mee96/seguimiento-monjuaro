import { InjectionToken } from '@angular/core';
export const NOW = new InjectionToken<() => Date>('Current instant', {
  factory: () => () => new Date(),
});
export const ZONE = new InjectionToken<() => string>('Device zone', {
  factory: () => () => Intl.DateTimeFormat().resolvedOptions().timeZone,
});
