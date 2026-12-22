import { sql } from '../db'
import { now as clockNow } from '../clock'
import { act, getBooking } from './store'
import { FLAG_REASONS, type FlagReason } from './machine'

/**
 * The founder's flag (v7.2): only an objective miss, only while the booking is live and before its payout
 * time (flag_by). A flag holds the money for the owner's /admin decision (release or refund). Taste is not a
 * reason. The role and the window are checked on the stored row before act, so a stranger or a late flag
 * never triggers a settle (no payout re-read, no X charge, no chain call); act checks both again under the
 * row lock.
 */

/** The reasons, in the order the flag sheet shows them. */
export const FLAG_LABELS: readonly { key: FlagReason; label: string }[] = [
  { key: 'deleted', label: 'Deleted' },
  { key: 'missing_must_have', label: 'Missing a must-have' },
  { key: 'wrong_account', label: 'Wrong account' },
  { key: 'broke_must_have', label: 'Broke a written must-have' },
]

const NOT_YOURS = "You can't do that on this booking."
const CANT = "This booking can't do that now."
const LATE = 'The 24 hours to flag this have passed.'
const NOTE_MAX = 500

type Done = { ok: true } | { error: string }

export async function flagBooking(code: string, founderXId: string, reason: FlagReason, note?: string, now: Date = clockNow()): Promise<Done> {
  if (typeof reason !== 'string' || !FLAG_REASONS.includes(reason)) return { error: 'Pick what is wrong.' }
  const text = typeof note === 'string' ? note.trim() : ''
  if (text.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.` }

  const b = typeof code === 'string' ? await getBooking(code) : null
  if (!b || typeof founderXId !== 'string' || !founderXId) return { error: NOT_YOURS }
  const [me] = await sql`select id from creators where x_user_id = ${founderXId}`
  if (!me || Number(me.id) !== b.founderId) return { error: NOT_YOURS }
  if (b.state !== 'live') return { error: CANT }
  if (!b.flagBy || now.getTime() >= b.flagBy.getTime()) return { error: LATE }

  const r = await act(code, { xUserId: founderXId }, 'flag', { flagReason: reason, note: text || undefined }, now)
  return 'error' in r ? { error: r.error } : { ok: true }
}
