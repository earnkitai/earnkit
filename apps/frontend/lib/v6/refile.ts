/**
 * v3.8 G-B I B (`track_v2`): a builder's re-file of one program's application under another of their projects. The row
 * MOVES (its project key changes, state, sent_at, proof, draft and history kept); when the named project already holds
 * a row of that program, the two MERGE into it: the stronger state (the B15 rule of linkInstallation, then the later
 * stage, then the newer `at`), the earliest sent_at, the proof's fields of both, the draft of the row that has one,
 * every history row, and the other row is removed only after. A move or merge writes one `refiled` history row naming
 * the key it came from (and anything of the other row that could not be kept beside the stronger one).
 * Design: docs/design-docs-and-implementation-plans/v3.8-g-b-i-b-refile.md.
 */
import { sql, type Db } from '../v5/db';
import { repoLock, sentForRepo } from '../v5/ledger';
import { identityFor } from '../v5/project-input';

type Row = {
  project_id: string | null; status: string; stage: string | null; at: Date; sent_at: Date | null; proof: Record<string, unknown> | null;
  application_id: string | null; draft_text: unknown; note: string | null; repo_id: string | null;
};

export type Refiled =
  | { done: 'moved' | 'merged'; from: string; status: string }
  | { done: 'here' }
  | { done: 'none' }
  | { done: 'many'; keys: string[] }
  | { done: 'taken'; at: Date };

/** The B15 rank (linkInstallation): a result beats an application, which beats a claim, a hold or a skip. Pure. */
const rankOf = (status: string): number => ({ won: 5, rejected: 4, no_result: 3, applied: 2 } as Record<string, number>)[status] ?? 1;
/** Of one rank, a stage after the send (interview, delivered) beats none. Pure. */
const stageOf = (stage: string | null): number => (stage === 'interview' || stage === 'delivered' ? 1 : 0);
/** Whether `a` is the stronger row of the two: by rank, then stage, then the newer `at` (a tie keeps `b`). Pure. */
export const stronger = (a: Pick<Row, 'status' | 'stage' | 'at'>, b: Pick<Row, 'status' | 'stage' | 'at'>): boolean =>
  rankOf(a.status) !== rankOf(b.status) ? rankOf(a.status) > rankOf(b.status)
    : stageOf(a.stage) !== stageOf(b.stage) ? stageOf(a.stage) > stageOf(b.stage)
    : a.at.getTime() > b.at.getTime();

/** The state of a row: what the stronger row brings to the merged one. */
const STATE = ['status', 'stage', 'held_reason', 'held_at', 'amount_usd', 'amounts', 'note', 'at', 'claimed_at', 'claimed_by', 'earlier_win', 'round',
  'submitted_by', 'fields_used', 'auto_applied', 'installation_id', 'asked_outcome_at', 'sent_by_installation_id', 'title'] as const;
/** The checked draft, kept together. */
const DRAFT = ['draft_text', 'draft_check', 'final_hash'] as const;

/**
 * Re-files the owner's row of `programId` under `to` (a project key, projectKeyOf). `from`: the key to take it from
 * when the owner holds the program under several other keys. A row sent onto a repo key another owner already sent
 * to this program stays where it is (`taken`, the one-per-repo rule of record). One transaction under the owner's
 * per-program lock (record's).
 */
export async function refileRow(owner: string, programId: string, to: string, o: { installationId: number; now: Date; from?: string; repoKey?: string | null }): Promise<Refiled> {
  return sql().begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${owner + ':' + programId}))`;
    const rows = await tx<Row[]>`SELECT project_id, status, stage, at, sent_at, proof, application_id, draft_text, note, repo_id FROM applications
      WHERE owner = ${owner} AND program_id = ${programId} ORDER BY at FOR UPDATE`;
    const keyOf = (r: Row) => r.project_id ?? '';
    const target = rows.find((r) => keyOf(r) === to);
    const others = rows.filter((r) => r !== target && (o.from === undefined || keyOf(r) === o.from));
    if (others.length === 0) return target && o.from === undefined ? { done: 'here' as const } : { done: 'none' as const };
    if (others.length > 1) return { done: 'many' as const, keys: others.map(keyOf) };
    const src = others[0];
    const from = keyOf(src);
    const sent = (r: Row) => r.status !== 'started' && r.status !== 'skipped';
    // The one-per-repo rule: a send moved onto a repo key is checked under that repo's lock, as record checks it.
    if (o.repoKey && sent(src) && !(target && sent(target))) {
      const repoId = src.repo_id === null ? null : Number(src.repo_id);
      await repoLock(tx, o.repoKey, programId, repoId);
      const other = await sentForRepo(tx, programId, o.repoKey, owner, repoId);
      if (other) return { done: 'taken' as const, at: other.at };
    }
    await tx`UPDATE application_history SET project_id = ${to || null} WHERE owner = ${owner} AND program_id = ${programId} AND COALESCE(project_id, '') = ${from}`;
    await moveSteps(tx, owner, programId, from, to);
    if (!target) {
      const repoId = src.repo_id === null ? null : Number(src.repo_id);
      await tx`UPDATE applications SET project_id = ${to || null}, repo_key = ${o.repoKey ?? null}, off_repo = NULL,
          identity = ${identityFor(to, repoId)}
        WHERE owner = ${owner} AND program_id = ${programId} AND COALESCE(project_id, '') = ${from}`;
      await history(tx, owner, programId, to, o, src.status, `Re-filed from ${from || 'no project'}.`);
      return { done: 'moved' as const, from, status: src.status };
    }
    const srcWins = stronger(src, target);
    const kept = srcWins ? src : target;
    const lost = srcWins ? target : src;
    const pick = (cols: readonly string[], fromSrc: boolean) =>
      cols.map((c) => (fromSrc ? tx`${tx(c)} = s.${tx(c)}` : tx`${tx(c)} = t.${tx(c)}`)).reduce((a, b) => tx`${a}, ${b}`);
    // The kept row is the named project's (its key, repo and identity stay); its state is the stronger row's.
    await tx`UPDATE applications t SET ${pick(STATE, srcWins)}, ${pick(DRAFT, target.draft_text === null && src.draft_text !== null)},
        sent_at = CASE WHEN t.sent_at IS NULL THEN s.sent_at WHEN s.sent_at IS NULL THEN t.sent_at ELSE LEAST(t.sent_at, s.sent_at) END,
        proof = CASE WHEN t.proof IS NULL AND s.proof IS NULL THEN NULL
          ELSE COALESCE(${srcWins ? tx`t.proof` : tx`s.proof`}, '{}'::jsonb) || COALESCE(${srcWins ? tx`s.proof` : tx`t.proof`}, '{}'::jsonb) END
      FROM applications s
      WHERE t.owner = ${owner} AND t.program_id = ${programId} AND COALESCE(t.project_id, '') = ${to}
        AND s.owner = ${owner} AND s.program_id = ${programId} AND COALESCE(s.project_id, '') = ${from}`;
    await tx`DELETE FROM applications WHERE owner = ${owner} AND program_id = ${programId} AND COALESCE(project_id, '') = ${from}`;
    // The application id is unique: carried only once the other row is gone.
    if (!target.application_id && src.application_id)
      await tx`UPDATE applications SET application_id = ${src.application_id} WHERE owner = ${owner} AND program_id = ${programId} AND COALESCE(project_id, '') = ${to}`;
    await history(tx, owner, programId, to, o, kept.status, mergeNote(from, kept, lost));
    return { done: 'merged' as const, from, status: kept.status };
  }) as Promise<Refiled>;
}

/** The `refiled` history row's note: where it came from, and what of the weaker row the merged one does not hold. Pure. */
export function mergeNote(from: string, kept: Pick<Row, 'status' | 'stage' | 'note' | 'proof' | 'draft_text'>, lost: Pick<Row, 'status' | 'stage' | 'note' | 'proof' | 'draft_text'>): string {
  const parts = [`Merged from ${from || 'no project'}; the other row was ${lost.stage ?? lost.status}.`];
  if (lost.note && lost.note !== kept.note) parts.push(`Its note: ${lost.note}`);
  const clash = Object.entries(lost.proof ?? {}).filter(([k, v]) => kept.proof && k in kept.proof && JSON.stringify(kept.proof[k]) !== JSON.stringify(v));
  if (clash.length > 0) parts.push(`Its proof: ${clash.map(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('; ')}.`);
  if (lost.draft_text !== null && kept.draft_text !== null) parts.push('Its checked draft was replaced by the kept row\'s.');
  return parts.join(' ');
}

/** The program's done steps move with the row; a step the named project already holds stays once. */
async function moveSteps(tx: Db, owner: string, programId: string, from: string, to: string): Promise<void> {
  await tx`INSERT INTO gaps_done (owner, installation_id, project_key, program_id, item, at)
    SELECT owner, installation_id, ${to}, program_id, item, at FROM gaps_done WHERE owner = ${owner} AND project_key = ${from} AND program_id = ${programId}
    ON CONFLICT (owner, project_key, program_id, item) DO NOTHING`;
  await tx`DELETE FROM gaps_done WHERE owner = ${owner} AND project_key = ${from} AND program_id = ${programId}`;
}

/** One history row for the re-file (status `refiled`, so no reader of sends, results or payments counts it). */
async function history(tx: Db, owner: string, programId: string, to: string, o: { installationId: number; now: Date }, status: string, note: string): Promise<void> {
  await tx`INSERT INTO application_history (owner, installation_id, program_id, status, note, at, source, project_id)
    VALUES (${owner}, ${o.installationId}, ${programId}, 'refiled', ${`${note} State: ${status}.`}, ${o.now}, 'builder', ${to || null})`;
}
