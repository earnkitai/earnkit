/**
 * Brain v2.0: calendar days in the founder's time zone. A day is a date there (`YYYY-MM-DD`); the brain serves one
 * day per date and answers when to come back for the next. Pure: `Intl` only, no import.
 */
export const DEFAULT_ZONE = 'Asia/Kolkata';
export const DEFAULT_BRIEF_TIME = '09:30';
/** How long before the brief time the bots should start, in minutes. */
export const LEAD_MINUTES = 45;

const DAY_FORM = /^\d{4}-\d{2}-\d{2}$/;
const TIME_FORM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 86_400_000;

/** Whether `zone` is a time zone name this runtime knows. */
export function isZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone === '' || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
/** Whether `time` is a 24 hour `HH:MM`. */
export const isBriefTime = (time: unknown): time is string => typeof time === 'string' && TIME_FORM.test(time);
/** Whether `day` is a real `YYYY-MM-DD` date. */
export const isDay = (day: unknown): day is string =>
  typeof day === 'string' && DAY_FORM.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;

/** The wall clock in `zone` at `at`, as the UTC milliseconds of the same digits. Throws on an unknown zone. */
function wallClock(at: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
  const n = (type: string): number => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
}

/** The date in `zone` at `now`. Throws on an unknown zone. */
export function dayOf(now: Date, zone: string): string {
  if (!isZone(zone)) throw new RangeError('Unknown time zone.');
  return new Date(wallClock(now, zone)).toISOString().slice(0, 10);
}

/** `day` moved by `n` dates. */
export function addDays(day: string, n: number): string {
  if (!isDay(day)) throw new RangeError('Not a date.');
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}
/** The dates from `a` to `b`: 0 for the same date, negative when `b` is earlier. */
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
/** The day of the week of `day`: 0 Sunday to 6 Saturday. */
export const dowOf = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

/**
 * When to call next after `day` is done: the next date's brief time less the lead, as local time with its offset,
 * like `2026-12-17T08:45:00+05:30`. Never before `now`, when given. Throws on an unknown zone, a malformed time or a
 * malformed date.
 */
export function comeBackAt(day: string, zone: string, briefTime: string = DEFAULT_BRIEF_TIME, now?: Date): string {
  if (!isZone(zone)) throw new RangeError('Unknown time zone.');
  if (!isBriefTime(briefTime)) throw new RangeError('The brief time is HH:MM.');
  const [h, m] = briefTime.split(':').map(Number);
  // The wall clock wanted, as if it were UTC.
  const wall = Date.parse(`${addDays(day, 1)}T00:00:00Z`) + (h * 60 + m - LEAD_MINUTES) * 60_000;
  // The zone's offset at that time: read at a first guess, then again at the corrected instant (a daylight change).
  let offset = wallClock(new Date(wall), zone) - wall;
  offset = wallClock(new Date(wall - offset), zone) - (wall - offset);
  let at = wall - offset;
  if (now && now.getTime() > at) {
    at = Math.floor(now.getTime() / 1000) * 1000;
    offset = wallClock(new Date(at), zone) - at;
  }
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset) / 60_000;
  const two = (x: number): string => String(Math.floor(x)).padStart(2, '0');
  return `${new Date(at + offset).toISOString().slice(0, 19)}${sign}${two(abs / 60)}:${two(abs % 60)}`;
}

/** The days left until the usage week resets on day of week `dow` (0 Sunday to 6 Saturday), today included: 1 to 7. */
export function daysUntilReset(day: string, dow: number): number {
  if (!isDay(day) || !Number.isInteger(dow) || dow < 0 || dow > 6) throw new RangeError('Not a date or a day of the week.');
  return (dow - dowOf(day) + 7) % 7 || 7;
}
/** The date the usage week resets next, after `day`. */
export const nextReset = (day: string, dow: number): string => addDays(day, daysUntilReset(day, dow));
/** The date the usage week that holds `day` began. */
export const weekStart = (day: string, dow: number): string => addDays(day, daysUntilReset(day, dow) - 7);

/** When Chief's routine runs, `HH:MM` in the founder's zone: the brief time less the lead. Pure. */
export function routineTime(briefTime: string): string {
  const [h, m] = briefTime.split(':').map(Number);
  const t = (((h * 60 + m - LEAD_MINUTES) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
