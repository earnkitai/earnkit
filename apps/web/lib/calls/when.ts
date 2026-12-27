/**
 * A time as the person reading it sees it: their own zone, always named. Pure and safe in the browser. The server doesn't
 * know the zone, so it writes UTC and the page changes it once it is interactive (app/ui/calls/When.tsx).
 */

export type Moment = { day: string; time: string; zone: string }

const part = (d: Date, zone: string, o: Intl.DateTimeFormatOptions, name: string): string =>
  new Intl.DateTimeFormat('en-US', { ...o, timeZone: zone }).formatToParts(d).find((p) => p.type === name)?.value ?? ''

/** "Tuesday 5 January", "10:00 AM", "India Standard Time". short: "Tue 5 Jan" and "GMT+5:30". Seconds are dropped, so a deadline never reads later than it is. */
export function moment(iso: string, zone: string, short = false): Moment {
  const d = new Date(iso)
  const width = short ? 'short' : 'long'
  const date: Intl.DateTimeFormatOptions = { weekday: width, day: 'numeric', month: width }
  return {
    day: ['weekday', 'day', 'month'].map((n) => part(d, zone, date, n)).join(' '),
    time: new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(d).replace(/\u202f/g, ' '),
    zone: part(d, zone, { timeZoneName: width }, 'timeZoneName'),
  }
}

/** One line of it: "Tue 5 Jan, 10:00 AM GMT+5:30". */
export const oneLine = (m: Moment): string => `${m.day}, ${m.time} ${m.zone}`

/** The value of a datetime-local box for `d`, in this device's zone. up: the next full minute, for an earliest time. */
export function boxValue(d: Date, up = false): string {
  const t = new Date(up ? Math.ceil(d.getTime() / 60_000) * 60_000 : d.getTime())
  const two = (n: number) => String(n).padStart(2, '0')
  return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}T${two(t.getHours())}:${two(t.getMinutes())}`
}

/** What a datetime-local box says, as a full time. Null while it is empty or half filled. */
export function boxTime(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** A 15 minute calendar event, for the "Add to calendar" file. Text is escaped, so a name can't add lines of its own. */
export function calendarFile(e: { code: string; at: string; title: string; url: string }): string {
  const t = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`
  const safe = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/[\r\n]+/g, ' ')
  const start = new Date(e.at).getTime()
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//EarnKit//Calls//EN', 'BEGIN:VEVENT', `UID:${e.code}@earnkit`, `DTSTAMP:${t(start)}`, `DTSTART:${t(start)}`, `DTEND:${t(start + 15 * 60_000)}`, `SUMMARY:${safe(e.title)}`, `URL:${e.url}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
}
