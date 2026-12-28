import type { TransactionSql } from 'postgres'
import { BUSY } from '../booking/store'
import { sql } from '../db'
import type { Link } from './links'

/** What the files of lib/intros share. */
export type Tx = TransactionSql

export const DAY_MS = 86_400_000

/** Whether intros run at all: their emails, and their part of the hourly sweep. KIT_INTROS: in production only when it is 1; elsewhere unless it is 0. */
export const introsOn = (env: Record<string, string | undefined> = process.env): boolean => (env.NODE_ENV === 'production' ? env.KIT_INTROS?.trim() === '1' : env.KIT_INTROS?.trim() !== '0')

/** Who is asking, as the server knows it: the X session's account, and the link they came with (readLink). Never from the page's data. */
export type Asker = { xUserId?: string | null; link?: Link | null }

/**
 * Why the money goes back. stopped: the person stopped our emails after the founder paid. late: it came after the intro had
 * ended, so that founder never learned who it was, and nothing we send them may name the person.
 */
export type RefundWhy = 'not_right' | 'not_met' | 'stopped' | 'late'

/**
 * What about a payment only the owner can solve. page_unknown: Stripe doesn't know the page. page_other: the page names another
 * intro. page_stuck: it can't be closed, or is complete but not paid. unreadable: Stripe won't let us look (our key, most likely).
 * refused: Stripe refused the refund. failed: the refund did not arrive. balance: it has waited days for money in our Stripe balance.
 */
export type OwnerWhy = 'page_unknown' | 'page_other' | 'page_stuck' | 'unreadable' | 'refused' | 'failed' | 'balance'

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

/**
 * One at a time until the transaction ends, for a rule that counts rows no single row lock covers. people: who is who, and who
 * is paired with whom (confirming, pairing, asking). refund: whose first refund it is. Taken before any row lock, but for refund,
 * whose holders wait for nothing else.
 */
export const oneAtATime = (tx: Tx, what: 'people' | 'refund' | 'owner') => tx`select pg_advisory_xact_lock(hashtext(${`kit.intros:${what}`}))`

export type IntroEmailKind = 'ask' | 'yes' | 'meet' | 'remind_1' | 'remind_5' | 'did_you_meet' | 'refund'
/** An email about an intro is due: written with the move, sent from the table (lib/intros/mail.ts). Once ever for each kind. */
export const queue = (tx: Tx, kind: IntroEmailKind, intros: { id: number; code: string }[], now: Date) =>
  tx`insert into intro_emails ${tx(intros.map((i) => ({ dedupe_key: `${kind}:${i.code}`, kind, intro_id: i.id, created_at: now })))} on conflict do nothing`
/** The email about a payment we never counted and sent back, once for each payment. Its key ends in the payment's id. */
export const queueReturned = (tx: Tx, introId: number, paymentId: string, now: Date) =>
  tx`insert into intro_emails (dedupe_key, kind, intro_id, created_at) values (${`returned:${paymentId}`}, 'returned', ${introId}, ${now}) on conflict do nothing`
/** The email with a code is due, for this row, this address (addressKey) and this nonce. */
export const queueConfirm = (tx: Tx, personId: number, address: string, nonce: string, now: Date) =>
  tx`insert into intro_emails (dedupe_key, kind, person_id, address, nonce, created_at) values (${`confirm:${personId}:${nonce}`}, 'confirm', ${personId}, ${address}, ${nonce}, ${now})`
