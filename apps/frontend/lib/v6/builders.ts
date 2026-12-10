/**
 * Builders: one row per GitHub account, or (v3.8 E5) per X account for a builder who signed in with X only; such a row
 * has no GitHub id or login, so nothing that reads `login` (owner lists, team checks) ever mistakes an X handle for a
 * GitHub login. Linking an installation moves its ledger from
 * 'i:<installation>' to 'b:<builder>', so every agent of one builder shares one ledger.
 */
import { inTx, sql, type Db } from '../v5/db';
import { flagOn } from '../v5/flags';
import { restoreEarlierSet } from './claims';
import { linkPerson } from './people';
import { type BuilderRecord, readRecord } from './record';
import type { XUser } from './x-auth';

/** `github_id` and `login` are null only for an X-only builder (v3.8 E5); `x_user_id` and `x_handle` only for one. */
export type Builder = { id: number; github_id: number | null; login: string | null; name: string | null; avatar_url: string | null; x_user_id: string | null; x_handle: string | null };
type GitHubUser = { github_id: number; login: string; name: string | null; avatar_url: string | null };
type Row = Omit<Builder, 'github_id'> & { github_id: string | number | null };

/** The name a builder signs in as: their GitHub login, else @handle on X. Pure. */
export const handleOf = (b: Pick<Builder, 'login' | 'x_handle'>): string => b.login ?? (b.x_handle ? `@${b.x_handle}` : '');

/** The ledger owner: 'b:<builder>' when linked, else 'i:<installation>'. Pure. */
export const ownerKey = (installationId: number, builderId: number | null): string =>
  builderId === null ? `i:${installationId}` : `b:${builderId}`;

/** An installation linked to one builder is never linked to another; a linked one gets no new code. */
export class LinkRefused extends Error {
  constructor(readonly reason: 'other_builder' | 'already_linked') {
    super(`link refused: ${reason}`);
    this.name = 'LinkRefused';
  }
}

// github_id is a bigint, which postgres.js reads as a string.
const builderOf = (r: Row): Builder => ({
  id: r.id, github_id: r.github_id == null ? null : Number(r.github_id), login: r.login, name: r.name, avatar_url: r.avatar_url, x_user_id: r.x_user_id, x_handle: r.x_handle,
});

/** Creates the builder, or updates the one with this GitHub id (login, name and avatar can change). */
export async function upsertBuilder(u: GitHubUser, now: Date): Promise<Builder> {
  const [r] = await sql()<Row[]>`
    INSERT INTO builders (github_id, login, name, avatar_url, created_at, last_seen_at)
    VALUES (${u.github_id}, ${u.login}, ${u.name}, ${u.avatar_url}, ${now}, ${now})
    ON CONFLICT (github_id) DO UPDATE
      SET login = EXCLUDED.login, name = EXCLUDED.name, avatar_url = EXCLUDED.avatar_url, last_seen_at = EXCLUDED.last_seen_at
    RETURNING id, github_id, login, name, avatar_url, x_user_id, x_handle`;
  return builderOf(r);
}

/** v3.8 E5: creates the X-only builder, or updates the one with this X id (the handle, name and avatar can change). */
export async function upsertXBuilder(u: XUser, now: Date): Promise<Builder> {
  const [r] = await sql()<Row[]>`
    INSERT INTO builders (x_user_id, x_handle, name, avatar_url, created_at, last_seen_at)
    VALUES (${u.x_user_id}, ${u.handle}, ${u.name}, ${u.avatar_url}, ${now}, ${now})
    ON CONFLICT (x_user_id) DO UPDATE
      SET x_handle = EXCLUDED.x_handle, name = EXCLUDED.name, avatar_url = EXCLUDED.avatar_url, last_seen_at = EXCLUDED.last_seen_at
    RETURNING id, github_id, login, name, avatar_url, x_user_id, x_handle`;
  return builderOf(r);
}

export async function getBuilder(id: number): Promise<Builder | null> {
  const [r] = await sql()<Row[]>`SELECT id, github_id, login, name, avatar_url, x_user_id, x_handle FROM builders WHERE id = ${id}`;
  return r ? builderOf(r) : null;
}

/** The builder's record and whether the stored row failed to parse; a missing builder reads as empty. */
export async function readStoredRecord(builderId: number, db: Db = sql()): Promise<{ record: BuilderRecord; broken: boolean }> {
  const [r] = await db<{ record: unknown }[]>`SELECT record FROM builders WHERE id = ${builderId}`;
  return readRecord(r?.record ?? {}, builderId);
}

/**
 * v3.8 G-B B: who a repo tie is read for (lib/v5/repo-public-tie.ts): the builder's GitHub login, their X handle, and
 * the GitHub logins their record names for the team (used only when the login's GitHub profile names the X handle).
 */
export async function tieWhoOf(builderId: number | null): Promise<{ login: string | null; x: string | null; claimed: string[] }> {
  if (builderId === null) return { login: null, x: null, claimed: [] };
  const b = await getBuilder(builderId);
  const claimed = b?.login ? [] : (await getRecord(builderId)).team.flatMap((m) => (m.github ? [m.github.replace(/^@/, '').replace(/^https:\/\/github\.com\//i, '').split('/')[0]] : []));
  return { login: b?.login ?? null, x: b?.x_handle ?? null, claimed: claimed.filter((l) => /^[a-z\d](?:[a-z\d-]{0,38})$/i.test(l)) };
}

/** The builder's record; an unreadable row reads as the empty record. */
export async function getRecord(builderId: number, db?: Db): Promise<BuilderRecord> {
  return (await readStoredRecord(builderId, db)).record;
}

export async function saveRecord(builderId: number, record: BuilderRecord, now: Date, db: Db = sql()): Promise<void> {
  const r = await db`UPDATE builders SET record = ${sql().json(JSON.parse(JSON.stringify(record)))}, record_updated_at = ${now} WHERE id = ${builderId}`;
  // v3.8 G-B A: a save that wrote no row never passes as saved.
  if (r.count === 0) throw new Error('record save: no builder row');
}

/**
 * Runs `fn` on the record under the row's lock (one transaction) and saves the record it returns,
 * unless that is null. An unreadable row, or no row at all, is never passed to `fn` nor saved over: `broken` is true.
 */
export async function withRecord<T>(
  builderId: number,
  now: Date,
  fn: (current: BuilderRecord) => { record: BuilderRecord | null; result: T },
): Promise<{ broken: true } | { broken: false; record: BuilderRecord; result: T }> {
  return inTx(undefined, async (tx) => {
    const [r] = await tx<{ record: unknown }[]>`SELECT record FROM builders WHERE id = ${builderId} FOR UPDATE`;
    // v3.8 G-B A: no row to save into is never read as an empty record a set then "saves" over (nothing would be written).
    if (!r) return { broken: true as const };
    const read = readRecord(r.record ?? {}, builderId);
    if (read.broken) return { broken: true as const };
    const out = fn(read.record);
    if (out.record) await saveRecord(builderId, out.record, now, tx);
    return { broken: false as const, record: out.record ?? read.record, result: out.result };
  });
}

export async function touchBuilder(id: number, now: Date): Promise<void> {
  await sql()`UPDATE builders SET last_seen_at = GREATEST(last_seen_at, ${now}) WHERE id = ${id}`;
}

/**
 * Links the installation to the builder and re-keys its ledger, in one transaction (the caller's
 * when `db` is one). On a program both ledgers hold, the stronger row stays and the other is dropped (v6.1.8 B15): a
 * result beats an application, which beats a claim or a skip; won beats rejected beats no_result whatever the time
 * (v6.1.9 N3); of two equal ones the newer `at` stays. History is
 * all kept; duplicate gap items are dropped. `migrated`: the applications moved. Linked to another
 * builder: LinkRefused and nothing changes; to this one again: only stray i: rows move. Linked to a builder id with no
 * builders row (v3.8 G-B I A): linked again, that id's b: ledger merged in first.
 */
export async function linkInstallation(installationId: number, builderId: number, now: Date, db?: Db): Promise<{ migrated: number }> {
  const to = ownerKey(installationId, builderId);
  return inTx(db, async (tx) => {
    const [inst] = await tx<{ builder_id: number | null; live: boolean }[]>`
      SELECT i.builder_id, EXISTS (SELECT 1 FROM builders b WHERE b.id = i.builder_id) AS live FROM installations i WHERE i.id = ${installationId} FOR UPDATE OF i`;
    // v3.8 G-B I A: a link to a builder row that no longer exists is no link: the installation links again, and that
    // builder's ledger (its rows were this installation's to read) merges into the new one before the installation's own.
    const dangling = inst?.builder_id != null && !inst.live ? inst.builder_id : null;
    if (inst?.builder_id != null && dangling === null && inst.builder_id !== builderId) throw new LinkRefused('other_builder');
    if (inst?.builder_id == null || dangling !== null)
      // Task 9 fix round 1 (N5): a promise kept before the link was never this builder's.
      await tx`UPDATE installations SET builder_id = ${builderId}, linked_at = ${now}, unlinked_at = NULL, unlinked_reason = NULL, promised = NULL, promised_at = NULL, former_builder_id = NULL WHERE id = ${installationId}`;
    // v6.1.21: the installation's person joins the builder's (carrying a test reason); never undone by an unlink.
    await linkPerson(tx, installationId, builderId);
    let migrated = 0;
    if (dangling !== null && dangling !== builderId) migrated += await mergeLedger(tx, ownerKey(installationId, dangling), to);
    return { migrated: migrated + (await mergeLedger(tx, ownerKey(installationId, null), to)) };
  });
}

/**
 * Moves the ledger `from` into `to` in the caller's transaction (linkInstallation): applications, their history, done
 * steps, reported projects and private program rows. On a program both hold, the stronger row stays (v6.1.8 B15).
 * Returns the applications moved.
 */
async function mergeLedger(tx: Db, from: string, to: string): Promise<number> {
  // Rows of both ledgers are locked in a stable order, so two links to one builder never interleave.
  await tx`SELECT 1 FROM applications WHERE owner IN (${from}, ${to}) ORDER BY owner, program_id FOR UPDATE`;
  // T5-F6 (v6.1.14): the dropped row's application id, carried onto the kept row when that one has none.
  // L28-4 (v6.1.16 Task 14): rows are one per program and project, so only the same project's rows meet. L35-2
  // (v6.1.16.1 Task 2): the same identity is the same project.
  const both = await tx<{ program_id: string; project_id: string | null; i_id: string | null; b_id: string | null }[]>`
    SELECT i.program_id, i.project_id, i.application_id AS i_id, b.application_id AS b_id FROM applications i JOIN applications b
      ON b.owner = ${to} AND b.program_id = i.program_id AND (COALESCE(b.project_id, '') = COALESCE(i.project_id, '') OR b.identity = i.identity) WHERE i.owner = ${from}`;
  // Final fix round (v6.1.22, C1): an earlier-round win is never lost in the merge. A claim or skip over it that meets
  // only a claim or skip goes back to that win first (and then ranks as a win); a row holding one that still loses
  // hands it, moved, to the kept row when that row holds none.
  const pair = (x: string, y: string) => tx`x.owner = ${x} AND y.owner = ${y} AND x.program_id = y.program_id
    AND (COALESCE(x.project_id, '') = COALESCE(y.project_id, '') OR x.identity = y.identity)`;
  for (const [x, y] of [[from, to], [to, from]])
    await tx`UPDATE applications x SET ${restoreEarlierSet(tx, 'x')} FROM applications y
      WHERE ${pair(x, y)} AND x.status IN ('started', 'skipped') AND x.earlier_win IS NOT NULL AND y.status IN ('started', 'skipped')`;
  for (const [x, y] of [[from, to], [to, from]])
    await tx`UPDATE applications x SET earlier_win = y.earlier_win || '{"moved": true}'::jsonb FROM applications y
      WHERE ${pair(x, y)} AND x.earlier_win IS NULL AND y.earlier_win IS NOT NULL`;
  // A later skip or claim from the unlinked time never replaces a win or an application (lane 7 relink); among
  // results, won beats rejected beats no_result whatever the time (v6.1.9 N3): a relink never loses a win.
  await tx`DELETE FROM applications i USING applications b
    WHERE i.owner = ${from} AND b.owner = ${to} AND i.program_id = b.program_id AND (COALESCE(i.project_id, '') = COALESCE(b.project_id, '') OR i.identity = b.identity)
      AND ((CASE i.status WHEN 'won' THEN 5 WHEN 'rejected' THEN 4 WHEN 'no_result' THEN 3 WHEN 'applied' THEN 2 ELSE 1 END)
        < (CASE b.status WHEN 'won' THEN 5 WHEN 'rejected' THEN 4 WHEN 'no_result' THEN 3 WHEN 'applied' THEN 2 ELSE 1 END)
        OR ((CASE i.status WHEN 'won' THEN 5 WHEN 'rejected' THEN 4 WHEN 'no_result' THEN 3 WHEN 'applied' THEN 2 ELSE 1 END)
          = (CASE b.status WHEN 'won' THEN 5 WHEN 'rejected' THEN 4 WHEN 'no_result' THEN 3 WHEN 'applied' THEN 2 ELSE 1 END) AND i.at <= b.at))`;
  await tx`DELETE FROM applications b USING applications i
    WHERE b.owner = ${to} AND i.owner = ${from} AND i.program_id = b.program_id AND (COALESCE(i.project_id, '') = COALESCE(b.project_id, '') OR i.identity = b.identity)`;
  const moved = await tx`UPDATE applications SET owner = ${to} WHERE owner = ${from}`;
  for (const p of both) {
    const id = p.i_id ?? p.b_id;
    if (id) await tx`UPDATE applications SET application_id = ${id} WHERE owner = ${to} AND program_id = ${p.program_id} AND COALESCE(project_id, '') = ${p.project_id ?? ''} AND application_id IS NULL`;
  }
  await tx`UPDATE application_history SET owner = ${to} WHERE owner = ${from}`;
  // A done step keeps its project (v6.1.10 L1c-1): only the same project's repeat is merged.
  await tx`DELETE FROM gaps_done i USING gaps_done b
    WHERE i.owner = ${from} AND b.owner = ${to} AND i.project_key = b.project_key AND i.program_id = b.program_id AND i.item = b.item`;
  await tx`UPDATE gaps_done SET owner = ${to} WHERE owner = ${from}`;
  // The reported projects (v6.1.13): the newer report of one project stays.
  await tx`DELETE FROM project_reports i USING project_reports b
    WHERE i.owner = ${from} AND b.owner = ${to} AND i.project_key = b.project_key AND i.at <= b.at`;
  await tx`DELETE FROM project_reports b USING project_reports i
    WHERE b.owner = ${to} AND i.owner = ${from} AND i.project_key = b.project_key`;
  await tx`UPDATE project_reports SET owner = ${to} WHERE owner = ${from}`;
  // v3.8 E8: the private program rows go with the ledger; of one id in both, the builder's own stays.
  await tx`DELETE FROM private_programs i USING private_programs b WHERE i.owner = ${from} AND b.owner = ${to} AND i.id = b.id`;
  await tx`UPDATE private_programs SET owner = ${to} WHERE owner = ${from}`;
  return moved.count;
}

/**
 * Unlinks the builder's own installation (v6.1.7 B10): its ledger rows stay with the builder, and `unlinked_at`
 * marks it so the agent's next find says it was unlinked. False when it is not this builder's. In the same
 * transaction its claims in the builder's ledger are released (L13-2, v6.1.14), so the builder's other agents send
 * them at once; its later calls write its own ledger, never the builder's.
 */
export async function unlinkInstallation(installationId: number, builderId: number, now: Date): Promise<boolean> {
  const owner = `b:${builderId}`;
  return sql().begin(async (tx) => {
    // T5-F4 (v6.1.14): the ledger's per-program lock on each of its claims first (in one order, so two unlinks never
    // deadlock), then the installation's row; a send or claim in flight either lands before the unlink or sees it
    // (ledger.record and claims.claim read the installation FOR SHARE under the same lock).
    const held = await tx<{ program_id: string }[]>`SELECT program_id FROM applications
      WHERE owner = ${owner} AND status = 'started' AND claimed_by = ${installationId} ORDER BY program_id`;
    for (const h of held) await tx`SELECT pg_advisory_xact_lock(hashtext(${owner + ':' + h.program_id}))`;
    // Task 9 fix round 1 (N5): the standing-approval promise was the builder's, so it goes with the link.
    // L28-10 (v6.1.16 Task 14): the builder's rows stay theirs; the installation remembers whose they are, so it never
    // sends again what that builder sent.
    const r = await tx`UPDATE installations SET builder_id = NULL, linked_at = NULL, unlinked_at = ${now}, unlinked_reason = 'unlinked', promised = NULL, promised_at = NULL,
        former_builder_id = ${builderId}
      WHERE id = ${installationId} AND builder_id = ${builderId}`;
    if (r.count === 0) return false;
    // Final fix round (v6.1.22, C1): a claim over an earlier-round win goes back to that win, never deleted.
    await tx`UPDATE applications SET ${restoreEarlierSet(tx)} WHERE owner = ${owner} AND status = 'started' AND claimed_by = ${installationId} AND earlier_win IS NOT NULL`;
    await tx`DELETE FROM applications WHERE owner = ${owner} AND status = 'started' AND claimed_by = ${installationId} AND earlier_win IS NULL`;
    // v6.1.16 Task 9 N5 (v6.1.17 Task 3): this agent's results-question markers for the builder go with the link.
    await tx`DELETE FROM outcome_asks WHERE installation_id = ${installationId} AND owner = ${owner}`;
    // v6.1.18 Task 4: and its sent-question markers.
    await tx`DELETE FROM sent_asks WHERE installation_id = ${installationId} AND owner = ${owner}`;
    return true;
  }) as Promise<boolean>;
}

/** True after an unlink until the notice is taken; reads only. A linked installation has none. */
export async function hasUnlinkedNotice(installationId: number): Promise<boolean> {
  const [r] = await sql()`SELECT 1 FROM installations WHERE id = ${installationId} AND unlinked_at IS NOT NULL AND builder_id IS NULL`;
  return Boolean(r);
}

/** Why the installation was unlinked, while its notice is untaken: on /me ('unlinked') or with the account ('deleted',
 *  v6.1.8 C51); a mark from before v6.1.8 reads as 'unlinked'. Null when there is none to show. */
export async function unlinkedReason(installationId: number): Promise<'unlinked' | 'deleted' | null> {
  const [r] = await sql()<{ reason: string | null }[]>`SELECT unlinked_reason AS reason FROM installations
    WHERE id = ${installationId} AND unlinked_at IS NOT NULL AND builder_id IS NULL`;
  return r ? (r.reason === 'deleted' ? 'deleted' : 'unlinked') : null;
}

/** True once after an unlink (find shows the notice); clears the mark. A linked installation has none to take. */
export async function takeUnlinkedNotice(installationId: number): Promise<boolean> {
  const r = await sql()`UPDATE installations SET unlinked_at = NULL, unlinked_reason = NULL
    WHERE id = ${installationId} AND unlinked_at IS NOT NULL AND builder_id IS NULL`;
  return r.count > 0;
}

/**
 * Removes the builder and everything theirs: sessions, their installations' link codes, the b: ledger, and their
 * reviewer rows (v6.1.7 B11). The screens they queued, with their applicants and outcomes, belong to the program and
 * stay, no longer tied to the builder (L15-18, v6.1.14). One transaction. Each linked installation is marked, so its
 * next call says the record was deleted (v6.1.8 C51).
 */
export async function deleteBuilder(id: number, now: Date = new Date()): Promise<void> {
  const owner = `b:${id}`;
  await sql().begin(async (tx) => {
    // Brain v1: the locks come first, before any row of the account is touched, in the order a re-link takes them
    // (installation, then builder, then its application rows), so a re-link and a delete at once never deadlock,
    // whether or not the builder has applications. The builder row is locked before the brain project rows, the
    // order checkin takes those two in. A report in flight holds its project's row lock (lockProject), so this
    // waits for it to commit and the deletes below see the rows it wrote; no row is added under a project once its
    // lock is held here.
    await tx`SELECT id FROM installations WHERE builder_id = ${id} ORDER BY id FOR UPDATE`;
    await tx`SELECT id FROM builders WHERE id = ${id} FOR UPDATE`;
    await tx`SELECT id FROM brain_projects WHERE builder_id = ${id} ORDER BY id FOR UPDATE`;
    await tx`DELETE FROM sessions WHERE builder_id = ${id}`;
    // v3.8 G-B B: the cached repo ties read for their login or X handle.
    await tx`DELETE FROM repo_ties WHERE who IN (SELECT lower(login) FROM builders WHERE id = ${id} AND login IS NOT NULL UNION SELECT 'x:' || lower(x_handle) FROM builders WHERE id = ${id} AND x_handle IS NOT NULL)`;
    await tx`DELETE FROM program_reviewers WHERE builder_id = ${id}`;
    await tx`UPDATE screen_jobs SET builder_id = NULL WHERE builder_id = ${id}`;
    await tx`DELETE FROM link_codes WHERE installation_id IN (SELECT id FROM installations WHERE builder_id = ${id})`;
    await tx`DELETE FROM applications WHERE owner = ${owner}`;
    await tx`DELETE FROM application_history WHERE owner = ${owner}`;
    await tx`DELETE FROM gaps_done WHERE owner = ${owner}`;
    await tx`DELETE FROM project_reports WHERE owner = ${owner}`;
    // v6.1.16 Task 9: the results-question markers and the promised sends go with the account.
    await tx`DELETE FROM outcome_asks WHERE owner = ${owner}`;
    await tx`DELETE FROM sent_asks WHERE owner = ${owner}`;
    // v3.8 E8: the builder's private program rows.
    await tx`DELETE FROM private_programs WHERE owner = ${owner}`;
    // v3.8 E17: their backtest entries and scores (children first; the foreign keys carry no ON DELETE action).
    await tx`DELETE FROM backtest_scores WHERE entry_id IN (SELECT id FROM backtest_entries WHERE builder_id = ${id})`;
    await tx`DELETE FROM backtest_entries WHERE builder_id = ${id}`;
    // Brain v1: their brain projects and everything under them (children first; the rows were locked at the top).
    await tx`DELETE FROM brain_people WHERE builder_id = ${id} OR project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${id})`;
    await tx`DELETE FROM brain_money WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${id})`;
    await tx`DELETE FROM brain_events WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${id})`;
    await tx`DELETE FROM brain_days WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${id})`;
    await tx`DELETE FROM brain_runs WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${id})`;
    await tx`DELETE FROM brain_projects WHERE builder_id = ${id}`;
    await tx`UPDATE installations SET builder_id = NULL, linked_at = NULL, unlinked_at = ${now}, unlinked_reason = 'deleted', promised = NULL, promised_at = NULL WHERE builder_id = ${id}`;
    // L28-10: a deleted record is nothing to read back.
    await tx`UPDATE installations SET former_builder_id = NULL WHERE former_builder_id = ${id}`;
    // v6.1.21: people rows are never deleted; the person just loses its builder.
    // v3.8 E3: and its verification, which was of the deleted account.
    // v3.8 E12 (L10, `form` on): delete on request clears the person too.
    if (flagOn('form')) {
      await tx`UPDATE installations SET person_id = NULL WHERE person_id IN (SELECT id FROM people WHERE builder_id = ${id})`;
      await tx`DELETE FROM people WHERE builder_id = ${id}`;
    }
    await tx`UPDATE people SET builder_id = NULL, verified_by = NULL, verified_at = NULL, account_created_at = NULL WHERE builder_id = ${id}`;
    await tx`DELETE FROM builders WHERE id = ${id}`;
  });
}
