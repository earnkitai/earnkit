import type { TransactionSql } from 'postgres'
import { newCode } from '../booking/code'
import { BUSY } from '../booking/store'
import { sql } from '../db'
import type { Link } from './links'

/** What the files of lib/intros share. */
export type Tx = TransactionSql

export const DAY_MS = 86_400_000

/** Who is asking, as the server knows it: the X session's account, and the link they came with (readLink). Never from the page's data. */
export type Asker = { xUserId?: string | null; link?: Link | null }

/**
 * Why the money goes back. stopped: the person stopped our emails after the founder paid. late: it came after the intro had
 * ended, so that founder never learned who it was, and nothing we send them may name the person.
 */
export type RefundWhy = 'not_right' | 'not_met' | 'stopped' | 'late'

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
export const oneAtATime = (tx: Tx, what: 'people' | 'refund') => tx`select pg_advisory_xact_lock(hashtext(${`kit.intros:${what}`}))`

export type IntroEmailKind = 'ask' | 'yes' | 'meet' | 'refund'
/** An email about an intro is due: written with the move, sent from the table (Task 3). Once ever for each kind. */
export const queue = (tx: Tx, kind: IntroEmailKind, intro: { id: number; code: string }, now: Date) =>
  tx`insert into intro_emails (dedupe_key, kind, intro_id, created_at) values (${`${kind}:${intro.code}`}, ${kind}, ${intro.id}, ${now}) on conflict do nothing`
/** A confirm email is due, for this row and this address (addressKey). The key starts with the row it was for: see behind in people.ts. */
export const queueConfirm = (tx: Tx, personId: number, address: string, now: Date) =>
  tx`insert into intro_emails (dedupe_key, kind, person_id, address, created_at) values (${`confirm:${personId}:${newCode()}`}, 'confirm', ${personId}, ${address}, ${now})`
