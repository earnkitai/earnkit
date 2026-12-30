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
 * refused: Stripe refused the refund. failed: the refund did not arrive. disputed: the founder asked their bank for the money. balance: it has waited days for money in our Stripe balance.
 */
export type OwnerWhy = 'page_unknown' | 'page_other' | 'page_stuck' | 'unreadable' | 'refused' | 'failed' | 'disputed' | 'balance'
/** What a refund is stored as when it does not go by itself any more, and the owner may close it by hand (settleByHand). Nothing may say then that it is on its way. */
export type Stuck = 'refused' | 'failed' | 'disputed'
export const isStuck = (why: OwnerWhy | null): why is Stuck => why === 'refused' || why === 'failed' || why === 'disputed'
/** What the owner should do about it, for their email and /admin. */
export const OWNER_SAYS: Record<OwnerWhy, string> = {
  page_unknown: "Stripe doesn't know this payment page. Check that KIT_STRIPE_KEY belongs to the account that made it. With the right key this solves itself.",
  page_other: 'This payment page names another intro. Look the payment up in Stripe. It stays here until that is sorted out.',
  page_stuck: "Stripe has not finished or closed this payment page. Look at the payment in Stripe. This solves itself once it is paid or expired.",
  unreadable: "Stripe won't let us look, or refund. Check what KIT_STRIPE_KEY is allowed to do. After that this solves itself.",
  refused: "Stripe refused this refund. Try it in Stripe's dashboard. If that fails too and there is no dispute, send the money another way, then close it here.",
  failed: 'This refund did not reach the founder. Check in Stripe that they have not disputed the payment, send the money another way, then close it here.',
  disputed: 'The founder disputes this payment with their bank. Answer the dispute in Stripe, and do not send money another way. If it is lost, their bank paid them back: close it here. If it is won, refund it in Stripe.',
  balance: 'This refund waits for money in our Stripe balance. Add funds in Stripe, and do not send money another way.',
}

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
export const oneAtATime = (tx: Tx, what: 'people' | 'refund' | 'owner' | 'ai') => tx`select pg_advisory_xact_lock(hashtext(${`kit.intros:${what}`}))`

/** The emails about money that goes back. */
export const MONEY_MAIL = ['refund', 'returned']
export type IntroEmailKind = 'ask' | 'yes' | 'meet' | 'remind_1' | 'remind_5' | 'did_you_meet' | 'did_you_too' | 'refund'
/** Due again: the news of a refund that was closed unsent, as the refund had failed, and that arrives after all. */
const dueAgain = (tx: Tx, now: Date) => tx`on conflict (dedupe_key) do update set closed_at = null, error = null, tries = 0, next_at = ${now}, created_at = case when intro_emails.maybe_at is null then ${now} else intro_emails.created_at end
  where intro_emails.closed_at is not null and intro_emails.kind in ('refund', 'returned')`
/** An email about an intro is due: written with the move, sent from the table (lib/intros/mail.ts). Once ever for each kind. */
export const queue = (tx: Tx, kind: IntroEmailKind, intros: { id: number; code: string }[], now: Date) =>
  tx`insert into intro_emails ${tx(intros.map((i) => ({ dedupe_key: `${kind}:${i.code}`, kind, intro_id: i.id, created_at: now })))} ${dueAgain(tx, now)}`
/** The email about a payment we never counted and sent back, once for each payment. Its key ends in the payment's id. */
export const queueReturned = (tx: Tx, introId: number, paymentId: string, now: Date) =>
  tx`insert into intro_emails (dedupe_key, kind, intro_id, created_at) values (${`returned:${paymentId}`}, 'returned', ${introId}, ${now}) ${dueAgain(tx, now)}`
/** The email with a code is due, for this row, this address (addressKey) and this nonce. */
export const queueConfirm = (tx: Tx, personId: number, address: string, nonce: string, now: Date) =>
  tx`insert into intro_emails (dedupe_key, kind, person_id, address, nonce, created_at) values (${`confirm:${personId}:${nonce}`}, 'confirm', ${personId}, ${address}, ${nonce}, ${now})`
