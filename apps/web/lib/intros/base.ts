import type { TransactionSql } from 'postgres'
import { sql } from '../db'
import type { Link } from './links'

/** What the files of lib/intros share. */
export type Tx = TransactionSql

export const DAY_MS = 86_400_000
export const BUSY = 'Busy. Try again in a moment.'
export const SIGN_IN = 'Sign in again.'
export const NOT_YOU = "You can't do that."

/** Who is asking, as the server knows it: the X session's account, and the link they came with (readLink). Never from the page's data. */
export type Asker = { xUserId?: string | null; link?: Link | null }

/**
 * An email that is now due: which one, to whom (intro_people ids), about which intro. key: once ever (intro_emails.dedupe_key).
 * why: for a refund. 'late' is money that came after the intro had ended, so that founder never learned who it was: their
 * email must not name the person. address: for confirm, the one address it goes to and its link is for; every other email goes to the
 * confirmed address of the row, unless that one stopped our emails. For the server only: nothing in here goes to a page.
 */
export type DueEmail = {
  kind: 'confirm' | 'ask' | 'yes' | 'meet' | 'refund'
  key: string
  to: number[]
  code: string | null
  why?: RefundWhy
  address?: string
}
export type RefundWhy = 'not_right' | 'not_met' | 'late'
export const due = (kind: Exclude<DueEmail['kind'], 'confirm'>, code: string, to: number[], why?: RefundWhy): DueEmail => ({ kind, key: `${kind}:${code}`, to, code, ...(why ? { why } : {}) })

/** One transaction that waits at most 5s for a lock, then answers BUSY. */
export async function inTx<T>(run: (tx: Tx) => Promise<T>): Promise<T | { error: string }> {
  try {
    return (await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      return run(tx as unknown as Tx)
    })) as T
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === '55P03' || code === '40P01') return { error: BUSY }
    throw e
  }
}

/** One at a time until the transaction ends, for a rule that counts rows no single row lock covers. */
export const oneAtATime = (tx: Tx, what: string) => tx`select pg_advisory_xact_lock(hashtext(${`kit.intros:${what}`}))`
