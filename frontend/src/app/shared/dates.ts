const clocks = new Map<string, Intl.DateTimeFormat>();
export function local(instant: Date, zone: string) {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clocks.set(zone, clock);
  }
  const [day, time] = clock.format(instant).split(' ');
  return { day, time };
}

// Use the calendar fields as a coordinate, independent of the host time zone.
export function shift(day: string, by: number) {
  const date = new Date(day + 'T12:00Z');
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}
export function difference(a: string, b: string) {
  return (Date.parse(a + 'T12:00Z') - Date.parse(b + 'T12:00Z')) / 86400000;
}
export function label(
  day: string,
  options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' },
) {
  return new Date(day + 'T12:00Z').toLocaleDateString('es-ES', { ...options, timeZone: 'UTC' });
}
export function monthStart(day: string, delta = 0) {
  const date = new Date(day.slice(0, 7) + '-01T12:00Z');
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 10);
}

// Sample the offsets on both sides of a possible transition. Round-tripping
// removes gaps and keeps both instants of a repeated wall-clock minute.
export function instants(day: string, time: string, zone: string) {
  const wall = Date.parse(day + 'T' + time + 'Z');
  if (!Number.isFinite(wall)) return [];
  const candidates = new Set<number>();
  for (const hours of [-24, 0, 24]) {
    const sample = wall + hours * 3600000;
    const fields = local(new Date(sample), zone);
    const offset = Date.parse(fields.day + 'T' + fields.time + 'Z') - sample;
    const candidate = wall - offset;
    const check = local(new Date(candidate), zone);
    if (check.day === day && check.time === time) candidates.add(candidate);
  }
  return [...candidates].sort((a, b) => a - b);
}

export interface MomentFields {
  day: string;
  time: string;
  occurrence: number | null;
}
export function momentFields(date: Date | undefined, zone: string): MomentFields {
  if (!date) return { day: '', time: '', occurrence: null };
  const { day, time } = local(date, zone);
  return {
    day,
    time,
    occurrence: instants(day, time, zone).indexOf(Math.floor(date.getTime() / 60000) * 60000),
  };
}
export function validateMoment(d: MomentFields, zone: string, now: Date) {
  const errors: Partial<Record<keyof MomentFields, string>> = {};
  if (!d.day) errors.day = 'Elige un día.';
  if (!d.time) errors.time = 'Indica la hora.';
  const choices = instants(d.day, d.time, zone);
  const moment = choices.length === 1 ? choices[0] : choices[d.occurrence ?? -1];
  if (d.day && d.time) {
    if (!choices.length) errors.time = 'Esa hora no existe ese día por el cambio de hora.';
    else if (moment === undefined) errors.occurrence = 'Elige cuál de las dos horas fue.';
    else if (moment > now.getTime() + 300000) errors.time = 'Esa hora todavía no ha llegado.';
  }
  return { errors, moment };
}

export function validDay(day: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    !day.startsWith('0000') &&
    Number.isFinite(Date.parse(day)) &&
    shift(day, 0) === day
  );
}
