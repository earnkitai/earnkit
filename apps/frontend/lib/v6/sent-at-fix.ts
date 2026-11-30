/**
 * v3.8 G-B I F (`track_v2`): a builder's correction of when they sent an application already tracked as sent. G-B rerun:
 * Filecoin, Arbitrum Mentorship ("Already sent on Nov 30") and Solana Foundation Grants ("Already tracked") kept the
 * first run's import time as sent_at, because a send or a result over a send was refused before its sent_at was read.
 * The row's sent_at moves (track checked the bounds: `sentAtProblem`), one `sent_at` history row records the change,
 * and no row is added. Design: docs/design-docs-and-implementation-plans/v3.8-g-b-i-f-sent-at-fix.md.
 */
import { sql } from '../v5/db';
import { isEarlierRound, pickRow, type EarlierWin } from '../v5/ledger';

const SENT = ['applied', 'won', 'rejected', 'no_result'];

export type SentAtFix = { from: Date | null; to: Date; changed: boolean };

/**
 * Moves the sent_at of the owner's sent row of `programId` (by project `key`; `anyRow`: the owner's one row whatever its
 * key) to `at`, under record's per-program lock. Null when there is no such row (none, not sent, an earlier round's
 * win, or several when `anyRow`). The same time again changes nothing (`changed` false, no history row).
 */
export async function correctSentAt(owner: string, programId: string, key: string, anyRow: boolean, at: Date, o: { installationId: number; now: Date }): Promise<SentAtFix | null> {
  return sql().begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${owner + ':' + programId}))`;
    const rows = await tx<{ project_id: string | null; off_repo: string | null; status: string; sent_at: Date | null; earlier_win: EarlierWin | null }[]>`
      SELECT project_id, off_repo, status, sent_at, earlier_win FROM applications WHERE owner = ${owner} AND program_id = ${programId} FOR UPDATE`;
    const row = pickRow(rows, key, anyRow);
    if (!row || !SENT.includes(row.status) || isEarlierRound(row)) return null;
    const from = row.sent_at;
    if (from?.getTime() === at.getTime()) return { from, to: at, changed: false };
    const pk = row.project_id ?? '';
    await tx`UPDATE applications SET sent_at = ${at} WHERE owner = ${owner} AND program_id = ${programId} AND COALESCE(project_id, '') = ${pk}`;
    // Its own status, so no reader of sends, results or payments counts it.
    await tx`INSERT INTO application_history (owner, installation_id, program_id, status, note, at, source, project_id)
      VALUES (${owner}, ${o.installationId}, ${programId}, 'sent_at', ${`Send date corrected from ${from?.toISOString() ?? 'none'} to ${at.toISOString()}.`}, ${o.now}, 'builder', ${pk || null})`;
    return { from, to: at, changed: true };
  }) as Promise<SentAtFix | null>;
}
