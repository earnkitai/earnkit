/**
 * Brain v2.0: what every brain tool call shares. The context of a call, the refusals (sign in, no project, which
 * project, not found, unreadable input) and `lockedProject`, the lock order every brain write takes: the founder's
 * row first, then the project's. Moved from v1's checkin.ts; the words a founder reads are unchanged.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inputErrorNote, refuse, type Refused } from '../v5/tool-input';
import {
  BAD_NAME_LINE, IDEA_TOO_LONG_LINE, NOT_FOUND_LINE, NO_PROJECT_LINE, OFFICIAL_NAME_LINE, TOO_MANY_LIVE_LINE, TOO_MANY_TOTAL_LINE,
  lockProject, noLiveLine, signInReply, whichProjectLine, type OpenResult, type Project, type ResolveResult,
} from './projects';

export type BrainContext = { builderId: number | null; installationId: number; now: Date };
/** The brain tools; a refusal's note names the one to call again. */
export type BrainTool = 'day' | 'report';
export type BrainReason = 'sign_in' | 'no_project' | 'which_project' | 'too_many' | 'not_found' | 'bad_input';
export type BrainRefusal = Refused & { reason: BrainReason; show_to_builder: string; agent_note: string; sign_in?: string; slugs?: string[] };

/** Optional text; blank or only spaces reads as absent. */
export const optionalText = z.string().nullish().transform((v) => (v == null || v.trim() === '' ? undefined : v));
/** The form of a gate name: a short lower-case name, like `validate>build`. */
export const GATE_NAME = /^[a-z0-9][a-z0-9_.:>-]{0,63}$/;
/** The outcome of a run that was closed because something else took its place. */
export const SUPERSEDED = 'superseded';
export const UNREADABLE_LINE = 'I could not read that.';

const signInNote = (tool: BrainTool): string => `Nothing was done. Show the line once, and call ${tool} again after the founder has signed in.`;
const nameProjectNote = (tool: BrainTool): string => `Nothing was done. Ask the founder which project, then call ${tool} again with project set to its name.`;
const NO_PROJECT_NOTE = 'Nothing was done. A project starts when you call day with idea set to the founder\'s idea in their own words, or to "none".';
const notFoundNote = (tool: BrainTool): string => `Nothing was done. Call ${tool} with no project to use the founder's own, or with one of their project names.`;
const tooManyNote = (tool: BrainTool): string => `Nothing was done. Call ${tool} with project set to one of the founder's projects.`;

const refusal = (reason: BrainReason, show_to_builder: string, agent_note: string, more: { sign_in?: string; slugs?: string[] } = {}): BrainRefusal =>
  refuse({ reason, show_to_builder, agent_note, ...more });

/** The refusal for a caller with no linked founder. */
export async function signInRefusal(ctx: { installationId: number; now: Date }, tool: BrainTool): Promise<BrainRefusal> {
  const r = await signInReply(ctx.installationId, ctx.now);
  return refusal('sign_in', r.show_to_builder, signInNote(tool), r.sign_in ? { sign_in: r.sign_in } : {});
}
/** The refusal for input the tool's schema did not accept. */
export const badInput = (detail: string, line: string = UNREADABLE_LINE): BrainRefusal => refusal('bad_input', line, inputErrorNote(detail));

type Found = OpenResult | ResolveResult;
type NotFound = Exclude<Found, { ok: true }>;
/** The refusal for a project that could not be picked, or 'sign_in' when the caller has no founder. Pure. */
export function projectRefusal(found: NotFound, tool: BrainTool): BrainRefusal | 'sign_in' {
  switch (found.reason) {
    case 'sign_in':
      return 'sign_in';
    case 'not_found':
      return refusal('not_found', NOT_FOUND_LINE, notFoundNote(tool));
    case 'no_project':
      // Every project is stopped: the same answer as no project, with the stopped ones named.
      return found.killed ? refusal('no_project', noLiveLine(found.killed), NO_PROJECT_NOTE, { slugs: found.killed }) : refusal('no_project', NO_PROJECT_LINE, NO_PROJECT_NOTE);
    case 'which_project':
      return refusal('which_project', whichProjectLine(found.slugs), nameProjectNote(tool), { slugs: found.slugs });
    case 'too_many':
      return refusal('too_many', found.limit === 'live' ? TOO_MANY_LIVE_LINE : TOO_MANY_TOTAL_LINE, tooManyNote(tool));
    case 'bad_name':
      return found.problem === 'reserved' ? badInput('name: reads as an official or payment address', OFFICIAL_NAME_LINE) : badInput('name: not usable as a project name', BAD_NAME_LINE);
    default:
      if (found.reason === 'bad_input' && found.problem === 'idea_too_long') return badInput('idea: over the limit; shorten it or send a summary', IDEA_TOO_LONG_LINE);
      return badInput('idea or name: empty, too long, or holding control characters');
  }
}
/**
 * The project a brain tool call means, locked: the founder's row first, then the project's, the same order in every
 * brain write, so none deadlocks. `find` picks the project on the transaction (`resolveProject`, or `openProject` for
 * a `day` call that starts one). A refusal, or 'sign_in' when the founder's row is gone, when there is none.
 */
export async function lockedProject(
  tx: postgres.TransactionSql,
  builderId: number,
  tool: BrainTool,
  find: (tx: postgres.TransactionSql) => Promise<Found>,
): Promise<{ project: Project; created: boolean; ideaIgnored: boolean } | BrainRefusal | 'sign_in'> {
  const owner = await tx`SELECT id FROM builders WHERE id = ${builderId} FOR UPDATE`;
  if (owner.length === 0) return 'sign_in';
  const found = await find(tx);
  if (!found.ok) return projectRefusal(found, tool);
  const project = await lockProject(tx, builderId, found.project.slug);
  if (!project) return refusal('not_found', NOT_FOUND_LINE, notFoundNote(tool));
  return { project, created: 'created' in found && found.created === true, ideaIgnored: 'idea_ignored' in found && found.idea_ignored === true };
}
