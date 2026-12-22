import { InjectionToken } from '@angular/core';

export function localDate(date: Date) {
  return [
    date.getFullYear().toString().padStart(4, '0'),
    ...[date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')),
  ].join('-');
}
export const TODAY = new InjectionToken<() => string>('Local day', {
  factory: () => () => localDate(new Date()),
});
function atNoon(day: string) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 12);
}
export function shift(day: string, offset: number) {
  const date = atNoon(day);
  date.setDate(date.getDate() + offset);
  return localDate(date);
}
export function week(end: string) {
  return Array.from({ length: 7 }, (_, i) => shift(end, i - 6));
}
const formatter = new Intl.DateTimeFormat('es-ES', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
export function dateLabel(day: string) {
  return formatter.format(atNoon(day)).replace(',', '');
}
export function shortDay(day: string) {
  return ['Do', 'Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá'][atNoon(day).getDay()];
}
