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
