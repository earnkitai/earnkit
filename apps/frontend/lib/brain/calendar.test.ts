/** Brain v2.0 task 5: calendar days in the founder's time zone. Pure. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_BRIEF_TIME, DEFAULT_ZONE, LEAD_MINUTES, addDays, comeBackAt, dayOf, daysBetween, daysUntilReset, isBriefTime, isDay, isZone, nextReset, weekStart, routineTime } from './calendar';

test('dayOf: the date in the zone, across midnight in Asia/Kolkata', () => {
  assert.equal(dayOf(new Date('2026-12-16T18:29:59Z'), 'Asia/Kolkata'), '2026-12-16');
  assert.equal(dayOf(new Date('2026-12-16T18:30:00Z'), 'Asia/Kolkata'), '2026-12-17');
  assert.equal(dayOf(new Date('2026-12-31T18:30:00Z'), 'Asia/Kolkata'), '2027-01-01');
  assert.equal(dayOf(new Date('2026-12-16T18:30:00Z'), 'UTC'), '2026-12-16');
});

test('dayOf: across a daylight change in America/New_York', () => {
  // 2026-03-08: clocks go from 02:00 to 03:00. Midnight is 05:00Z before it and 04:00Z after.
  assert.equal(dayOf(new Date('2026-03-08T04:59:59Z'), 'America/New_York'), '2026-03-07');
  assert.equal(dayOf(new Date('2026-03-08T05:00:00Z'), 'America/New_York'), '2026-03-08');
  assert.equal(dayOf(new Date('2026-03-09T03:59:59Z'), 'America/New_York'), '2026-03-08');
  assert.equal(dayOf(new Date('2026-03-09T04:00:00Z'), 'America/New_York'), '2026-03-09');
  // 2026-11-01: clocks go back. The date is 25 hours long.
  assert.equal(dayOf(new Date('2026-11-01T04:00:00Z'), 'America/New_York'), '2026-11-01');
  assert.equal(dayOf(new Date('2026-11-02T04:59:59Z'), 'America/New_York'), '2026-11-01');
  assert.equal(dayOf(new Date('2026-11-02T05:00:00Z'), 'America/New_York'), '2026-11-02');
});

test('comeBackAt: the next date at the brief time less the lead, with the offset', () => {
  assert.deepEqual([DEFAULT_ZONE, DEFAULT_BRIEF_TIME, LEAD_MINUTES], ['Asia/Kolkata', '09:30', 45]);
  assert.equal(comeBackAt('2026-12-16', 'Asia/Kolkata', '09:30'), '2026-12-17T08:45:00+05:30');
  assert.equal(comeBackAt('2026-12-16', 'Asia/Kolkata'), '2026-12-17T08:45:00+05:30');
  assert.equal(comeBackAt('2026-12-31', 'UTC', '07:00'), '2027-01-01T06:15:00+00:00');
  // The offset is the one in force at that time: either side of both daylight changes.
  assert.equal(comeBackAt('2026-03-06', 'America/New_York', '09:30'), '2026-03-07T08:45:00-05:00');
  assert.equal(comeBackAt('2026-03-07', 'America/New_York', '09:30'), '2026-03-08T08:45:00-04:00');
  assert.equal(comeBackAt('2026-10-31', 'America/New_York', '09:30'), '2026-11-01T08:45:00-05:00');
  // A brief soon after midnight: the lead lands on the date before.
  assert.equal(comeBackAt('2026-12-16', 'Asia/Kolkata', '00:15'), '2026-12-16T23:30:00+05:30');
  // The answer is the same instant as the local time it names.
  assert.equal(new Date(comeBackAt('2026-12-16', 'Asia/Kolkata')).toISOString(), '2026-12-17T03:15:00.000Z');
});

test('daysUntilReset counts today; nextReset and weekStart are the dates either side', () => {
  // 2026-12-16 is a Wednesday. The week resets on Monday.
  assert.equal(daysUntilReset('2026-12-16', 1), 5);
  assert.equal(nextReset('2026-12-16', 1), '2026-12-21');
  assert.equal(weekStart('2026-12-16', 1), '2026-12-14');
  // On the reset day the whole week is ahead.
  assert.equal(daysUntilReset('2026-12-14', 1), 7);
  assert.equal(weekStart('2026-12-14', 1), '2026-12-14');
  assert.equal(daysUntilReset('2026-12-20', 1), 1);
  assert.equal(daysUntilReset('2026-12-16', 3), 7);
  assert.equal(daysUntilReset('2026-12-16', 0), 4);
  for (const dow of [-1, 7, 1.5]) assert.throws(() => daysUntilReset('2026-12-16', dow), RangeError);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.deepEqual([daysBetween('2026-12-14', '2026-12-16'), daysBetween('2026-12-16', '2026-12-16'), daysBetween('2026-12-16', '2026-12-14')], [2, 0, -2]);
});

test('an unknown zone and a malformed time or date are refused', () => {
  for (const zone of ['Mars/Olympus', '', 'IST+5', null, 5, 'a'.repeat(80)]) assert.equal(isZone(zone), false, String(zone));
  for (const zone of ['Asia/Kolkata', 'America/New_York', 'UTC', 'Europe/London']) assert.equal(isZone(zone), true, zone);
  for (const time of ['9:30', '24:00', '09:60', '0930', '09:30:00', '', null, 930]) assert.equal(isBriefTime(time), false, String(time));
  for (const time of ['00:00', '09:30', '23:59']) assert.equal(isBriefTime(time), true, time);
  for (const day of ['2026-02-30', '2026-13-01', '26-12-16', '2026-12-16T00:00', '', null]) assert.equal(isDay(day), false, String(day));
  assert.equal(isDay('2028-02-29'), true);
  assert.throws(() => dayOf(new Date(), 'Mars/Olympus'), RangeError);
  assert.throws(() => comeBackAt('2026-12-16', 'Mars/Olympus', '09:30'), RangeError);
  assert.throws(() => comeBackAt('2026-12-16', 'Asia/Kolkata', '9.30'), RangeError);
  assert.throws(() => comeBackAt('2026-02-30', 'Asia/Kolkata', '09:30'), RangeError);
});

test('calendar.ts imports nothing', () => {
  assert.equal(/^\s*import\s/m.test(readFileSync(join(process.cwd(), 'apps', 'frontend', 'lib', 'brain', 'calendar.ts'), 'utf8')), false);
});

test('routineTime is the brief time less the lead, on the clock', () => {
  assert.deepEqual([routineTime('09:30'), routineTime('00:10'), routineTime('07:00')], ['08:45', '23:25', '06:15']);
});
