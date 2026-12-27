import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boxTime, boxValue, calendarFile, moment, oneLine } from './when'

const T = '2027-01-05T20:30:59.000Z'

test('a time is in the zone asked for, and the zone is named', () => {
  assert.deepEqual(moment(T, 'UTC'), { day: 'Tuesday 5 January', time: '8:30 PM', zone: 'Coordinated Universal Time' })
  // Past midnight there: the day moves too.
  assert.deepEqual(moment(T, 'Asia/Kolkata'), { day: 'Wednesday 6 January', time: '2:00 AM', zone: 'India Standard Time' })
  assert.equal(oneLine(moment(T, 'Asia/Kolkata', true)), 'Wed 6 Jan, 2:00 AM GMT+5:30')
  assert.equal(oneLine(moment(T, 'America/Los_Angeles', true)), 'Tue 5 Jan, 12:30 PM PST')
  assert.equal(moment('2027-07-05T20:30:00Z', 'America/Los_Angeles').zone, 'Pacific Daylight Time')
})

test('what the box says and the time it stands for go both ways', () => {
  const d = new Date('2027-01-05T20:30:00Z')
  assert.equal(boxTime(boxValue(d)), d.toISOString())
  assert.equal(boxTime(boxValue(new Date(d.getTime() + 1), true)), '2027-01-05T20:31:00.000Z')
  for (const v of ['', '2027-01-05', 'soon']) assert.equal(boxTime(v), null)
})

test('the calendar file is one 15 minute event, whatever the name says', () => {
  const f = calendarFile({ code: 'abcdefghij', at: '2027-01-05T20:30:00.000Z', title: 'Call with A, B;\r\nATTENDEE:x', url: 'https://example.com/b/abcdefghij' })
  assert.match(f, /\r\nDTSTART:20270105T203000Z\r\nDTEND:20270105T204500Z\r\n/)
  assert.match(f, /\r\nSUMMARY:Call with A\\, B\\; ATTENDEE:x\r\n/)
  assert.ok(!/\r\nATTENDEE/.test(f))
})
