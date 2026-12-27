import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, type Booking } from '../booking/machine'
import { ownerTurn, refundShown, REFUND_CHANGED } from '../booking/call-rules'
import { afterLine, answerLine, closeTime, decidedLine, notAgreed, payPromise, turnLine, waitingLine, type Line } from './says'
import type { CallView } from './view'
import { at, CALL, clocks, D, funded, go, H, iso, live, M, requested, seen, theirs, accepted } from './test-call'

/** Every sentence, played out: what it promises is what the state machine then does. */

type Side = 'creator' | 'founder'
const text = (l: Line) => l.map((p) => (typeof p === 'string' ? p : `[${p.at}]`)).join('')
/** Where the money is once `ms` has passed. */
function ends(b: Booking, ms: number): 'refunded' | 'paid' | 'EarnKit' {
  const c = clocks(b, ms)
  if (c.state === 'released') return 'paid'
  if (c.state === 'refunded' || c.state === 'missed') return 'refunded'
  assert.ok(ownerTurn(c, at(ms)), `nobody's turn in ${c.state}`)
  return 'EarnKit'
}
const END = CALL + 15 * M
/** The three ways a report goes on. */
const branches = (b: Booking, by: Side, ms: number) => {
  const other = by === 'founder' ? 'creator' : 'founder'
  return {
    agree: ends(go(b, 'answer_report', at(ms + H), { by: other, answer: 'agree' }), ms + H),
    disagree: ends(go(b, 'answer_report', at(ms + H), { by: other, answer: 'disagree' }), ms + H),
    silence: ends(b, ms + 24 * H),
  }
}

test('the promise under the pay button: a report within a day refunds, a disagreement or an unclear one is ours', () => {
  const p = payPromise('Maya', 25000)
  assert.equal(p.main, "If Maya doesn't show up, tell us within a day and you get all $250 back.")
  assert.match(p.small, /remember it differently, or it isn't clear, EarnKit decides/)
  for (const b of [live(), go(theirs(), 'agree_time', at(2 * H), { by: 'founder', callAt: at(CALL) }), theirs()])
    for (const ms of [CALL + M, END, CALL + 24 * H]) {
      const r = branches(go(b, 'report', at(ms), { by: 'founder', report: 'no_show' }), 'founder', ms)
      assert.deepEqual(r, { agree: 'refunded', disagree: 'EarnKit', silence: 'refunded' })
    }
  // "it isn't clear": a silent person on a rushed time. And with no word from the founder, the person is paid.
  assert.equal(branches(go(live(6 * H), 'report', at(7 * H), { by: 'founder', report: 'no_show' }), 'founder', 7 * H).silence, 'EarnKit')
  assert.equal(ends(live(), END + 24 * H), 'paid')
})

test('waiting for an answer, and giving one: both sides read what each branch does', () => {
  const cases: [string, Booking, Side, number, 'no_show' | 'had_call'][] = [
    ['founder', live(), 'founder', CALL + H, 'no_show'],
    ['founder, rushed', live(6 * H), 'founder', 7 * H, 'no_show'],
    ['founder, not agreed', theirs(), 'founder', CALL + H, 'no_show'],
    ['person', live(), 'creator', CALL + H, 'no_show'],
    ['person, not agreed', theirs(), 'creator', CALL + H, 'no_show'],
    ['claim', live(), 'creator', 3 * H, 'had_call'],
  ]
  for (const [name, before, by, ms, what] of cases) {
    const b = what === 'had_call' ? go(before, 'had_call', at(ms), { by }) : go(before, 'report', at(ms), { by, report: 'no_show' })
    const r = branches(b, by, ms)
    const w = seen(b, by, ms)
    const a = seen(b, by === 'founder' ? 'creator' : 'founder', ms)
    assert.ok(w.screen.is === 'waiting' && a.screen.is === 'answer', name)
    const waiting = text(waitingLine(w.screen, by, 'Them', w))
    const answer = text(answerLine(a.screen, a.side, 'Them'))
    const limit = `[${iso(ms + 24 * H)}]`
    assert.ok(waiting.includes(limit) && answer.includes(limit), name)
    const mine = by === 'founder' ? 'all $250 comes back to you' : 'your $200 is on its way'
    assert.equal(r.agree, by === 'founder' ? 'refunded' : 'paid', name)
    assert.equal(r.disagree, 'EarnKit', name)
    // The clause that names silence ends in what silence does.
    const [settles, ours] = [`or we don't hear back by ${limit}, ${mine}.`, `or we don't hear back by ${limit}, EarnKit looks at it and decides.`]
    assert.ok(waiting.includes(r.silence === 'EarnKit' ? ours : settles), `${name}: ${waiting}`)
    assert.ok(!waiting.includes(r.silence === 'EarnKit' ? settles : ours), name)
    assert.match(waiting, /EarnKit looks at it and decides/, name)
    assert.ok(answer.includes(a.side === 'founder' ? 'Them is paid now' : 'Them gets the money back now'), name)
    assert.ok(answer.includes(r.silence === 'EarnKit' ? `If we don't hear from you by ${limit}, EarnKit` : `The same if we don't hear from you by ${limit}`), name)
    // The same on /home and /bookings.
    const row = turnLine({ ...a, first: 'Them' })!
    assert.equal(row.what, what === 'had_call' ? 'Them says you already had the call' : "Them says the call didn't happen")
    assert.ok(text(row.line).startsWith(`Answer by ${limit}`), name)
    assert.ok(text(row.line).endsWith(r.silence === 'EarnKit' ? 'EarnKit looks at it and decides.' : a.side === 'founder' ? 'or Them is paid.' : 'or Them gets the money back.'), name)
  }
})

test('a time less than 24 hours away: said exactly when it takes away the right to call off', () => {
  const now = 2 * H
  for (const ahead of [M, 5 * H, 24 * H - M, 24 * H, 24 * H + M, 3 * D]) {
    const { close } = seen(funded(), 'founder', now).can.time!
    const said = ahead < close!
    const b = go(funded(), 'set_time', at(now), { by: 'founder', callAt: at(now + ahead) })
    assert.equal('error' in apply(b, 'call_off', at(now), { by: 'founder' }), said, `${ahead / H}h`)
    const report = go(b, 'report', at(now + ahead + H), { by: 'founder', report: 'no_show' })
    assert.equal(ends(report, now + ahead + 25 * H), said ? 'EarnKit' : 'refunded', `${ahead / H}h`)
  }
  assert.match(closeTime('Maya'), /won't be able to call it off\. If Maya doesn't show up and doesn't answer us, EarnKit looks at it and decides\./)
  // Correcting the first time can still pick one that near; a move and the person's time can't.
  assert.notEqual(seen(live(), 'founder', H + M).can.time!.close, null)
  assert.equal(seen(live(), 'founder', 2 * H).can.time!.close, null)
  assert.equal(seen(funded(), 'creator', now).can.time!.close, null)
})

test('a time nobody agreed to: silence is ours to decide, and is said to both; an agreed one pays', () => {
  assert.equal(ends(theirs(), END + 24 * H), 'EarnKit')
  for (const side of ['founder', 'creator'] as const) {
    assert.match(notAgreed(side, 'Them'), /don't hear from (you|them) after the call, EarnKit looks at it and decides\.$/)
    const v = seen(theirs(), side, END)
    assert.ok(v.screen.is === 'after')
    assert.match(text(afterLine(side, 'Them', v.agreed, v.screen.pays!)), new RegExp(`by \\[${iso(END + 24 * H)}\\], EarnKit looks`))
  }
  const agreed = go(theirs(), 'agree_time', at(2 * H), { by: 'founder', callAt: at(CALL) })
  assert.equal(ends(agreed, END + 24 * H), 'paid')
  assert.match(text(afterLine('founder', 'Them', true, iso(1))), /Them is paid after \[/)
  // Whether or not the person answered, their line stays true.
  assert.equal(text(afterLine('creator', 'Them', true, 'x')), "You're paid after [x], unless one of you tells us something went wrong.")
  assert.match(text(turnLine({ ...seen(theirs(), 'founder', 2 * H), first: 'Maya' })!.line), /don't confirm it/)
})

test('calling off: the refund time they read is the one they get, or nothing is called off', () => {
  const press = (ms: number, shown?: string) => apply(live(), 'call_off', at(ms), { by: 'founder', refundShown: shown })
  const shownAt = (ms: number) => { const o = seen(live(), 'founder', ms).can.off; assert.ok(o && 'refunds' in o); return o.refunds }
  const early = shownAt(CALL - 49 * H)
  assert.equal(early, 'day')
  // Read at 49h and pressed at 47h: the date would be three days later, so it asks again with the new one.
  assert.deepEqual(press(CALL - 47 * H, early), { error: REFUND_CHANGED })
  const late = shownAt(CALL - 47 * H)
  assert.equal(late, iso(END + 24 * H))
  for (const [ms, shown] of [[CALL - 47 * H, late], [CALL - 30 * H, late], [CALL - 48 * H - 1, early], [2 * H, early]] as const) {
    const r = press(ms, shown)
    assert.ok(!('error' in r), String(ms))
    assert.equal(refundShown(r.patch.callDecision!), shown)
    assert.equal(ends({ ...live(), ...r.patch }, new Date(r.patch.callDecision!.dueAt).getTime() - at(0).getTime()), 'refunded')
  }
  for (const bad of ['', 'now', 'undefined', iso(1)]) assert.deepEqual(press(2 * H, bad), { error: REFUND_CHANGED })
  // The person's is always at once.
  assert.ok(!('error' in apply(live(), 'call_off', at(2 * H), { by: 'creator', refundShown: 'now' })))
  assert.deepEqual(apply(live(), 'call_off', at(2 * H), { by: 'creator', refundShown: 'day' }), { error: REFUND_CHANGED })
})

test('how it ended: a founder who lost reads the decision and where the money went; one it went fine for reads nothing more', () => {
  const at2 = CALL + 2 * H
  const flagged = go(live(), 'report', at(CALL + H), { by: 'founder', report: 'other', note: 'Not what we agreed' })
  const line = (v: CallView) => (v.screen.is === 'ended' ? decidedLine(v.screen, v.side, v.them.first, v) : 'not ended')
  const paid = clocks(go(flagged, 'release', at(at2)), at2)
  assert.equal(line(seen(paid, 'founder', at2)), 'EarnKit looked at what both of you told us. $200 went to Maya, and $50 was our fee.')
  assert.equal(line(seen(paid, 'creator', at2)), 'EarnKit looked at what both of you told us.')
  const back = clocks(go(flagged, 'refund', at(at2)), at2)
  for (const s of ['founder', 'creator'] as const) assert.equal(line(seen(back, s, at2)), 'EarnKit looked at what both of you told us.')
  const fine = clocks(go(live(), 'confirm', at(at2), { by: 'founder' }), at2)
  const quiet = clocks(live(), END + 24 * H)
  for (const b of [fine, quiet]) for (const s of ['founder', 'creator'] as const) assert.equal(line(seen(b, s, END + 24 * H)), null)
})

test('what waits on someone, with its deadline and what comes after', () => {
  const row = (b: Booking, side: Side, ms = 1) => { const t = turnLine({ ...seen(b, side, ms), first: 'Them' })!; return `${t.what} | ${text(t.line)}` }
  assert.equal(row(requested(), 'creator'), `Them would like a call with you | Answer by [${iso(72 * H)}]. After that the request closes.`)
  assert.match(row(accepted(), 'founder'), /^Them said yes \| Pay by \[/)
  assert.equal(row(funded(), 'founder'), `Your call with Them is paid | Pick a time by [${iso(14 * D)}], or all $250 comes back to you.`)
  assert.equal(ends(funded(), 14 * D), 'refunded')
  assert.equal(row(live(), 'founder', END), `How was the call with Them? | If we don't hear from you, Them is paid after [${iso(END + 24 * H)}].`)
})
