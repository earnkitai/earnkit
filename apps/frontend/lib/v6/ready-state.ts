/**
 * v3.9.2 (dogfood 2026-12-06, `apply_ready`): what still stops the agent's send of a ready program, so a row's `ready`
 * means the agent can send it now. A "ready" row in the dogfood still needed a Devpost account or a demo video, and a
 * game hackathon read ready for EarnKit. Each blocker has a kind a caller sorts on and a line; `next` is the one step.
 * A sign-in is `browser`: an agent with a browser signs in and sends, so it leaves the row ready. Every other kind is
 * hard: `ready` false until it is gone. Design: docs/design-docs-and-implementation-plans/v3.9.2-apply-flow-friction.md.
 * Pure.
 */
import { looseFit, type Verdict } from '../v5/eligibility';
import { unvouchedRequired, type Field } from '../v5/prefill';
import type { ProgramRow } from '../v5/programs';
import type { RepoFacts } from '../v5/repo-facts';
import { builderPresses } from './find-record';
import { hasDoc, type BuilderRecord } from './record';

export const SEND_BLOCKER_KINDS = ['browser', 'builder_click', 'in_person', 'asset', 'builder_input', 'loose_fit', 'claimed', 'held'] as const;
export type SendBlocker = { kind: (typeof SEND_BLOCKER_KINDS)[number]; text: string };
export type ReadyState = { ready: boolean; blockers: SendBlocker[]; next: string };

/** The documents a program's `needs` names, in the record's words. */
const ASSET_WORDS: Record<string, string> = {
  founder_video: 'a founder video link', demo_video: 'a demo video link', resume: 'a resume link', deck: 'a deck link', pitch_pdf: 'a pitch PDF link',
};
const signInName = (row: ProgramRow): string | null =>
  row.file.sign_in === 'none' ? null
  : row.file.sign_in === 'platform' ? (row.file.platform_name ?? 'platform')
  : row.file.sign_in === 'google' ? 'Google' : row.file.sign_in === 'github' ? 'GitHub' : 'email';

export const SEND_NOW = 'Draft from the fields, run track check, then send.';

/**
 * The send state of one ready program for this project. `record` null: unlinked (no policy set, no documents, nothing
 * to save to). `fields` and `needYou` are prefill's for the same program. `ruleYes`: the builder confirmed its rule (the
 * row's `rule_yes`), so a keyword miss is no loose fit (review NB3). Pure.
 */
export function readyState(row: ProgramRow, v: Pick<Verdict, 'long_shot'>, facts: RepoFacts, record: BuilderRecord | null, fields: Field[], needYou: string[], ruleYes = false): ReadyState {
  const f = row.file;
  const hard: (SendBlocker & { next: string })[] = [];
  if (f.in_person) hard.push({ kind: 'in_person', text: 'the builder applies and attends in person', next: 'The builder applies in person; draft the answers for them.' });
  else if (builderPresses(f, record?.policy ?? null))
    hard.push({
      kind: 'builder_click',
      text: record?.policy.agent_may_submit === false ? 'the record says the agent may not submit' : 'the program takes the builder\'s own submit',
      next: 'Draft it, run track check, and hand the checked text to the builder to send.',
    });
  // A document the program needs, or a required file or video field with nothing in the record.
  const assets = new Set(f.needs.filter((n) => !record || !hasDoc(record, n)).map((n) => ASSET_WORDS[n] ?? n));
  const assetKeys = new Set<string>();
  for (const x of fields)
    if (x.required && !x.value && x.from === 'builder' && (x.kind === 'demo_video' || x.type === 'file')) {
      assets.add(x.kind === 'demo_video' ? ASSET_WORDS.demo_video : `a file for "${x.label}"`);
      assetKeys.add(x.key);
    }
  // Review NB4: unlinked, there is no record to save to.
  const save = record ? ' and save it with record' : '';
  for (const a of assets) hard.push({ kind: 'asset', text: `needs ${a} in the record`, next: `Ask the builder for ${a} once${save}.` });
  // What only the builder gives, past the assets already named (a phone, a handle, a personal fact): need_you is
  // `unvouchedRequired` in its order.
  const inputs = unvouchedRequired(fields).flatMap((x, i) => (assetKeys.has(x.key) ? [] : [needYou[i] ?? x.label.toLowerCase()]));
  if (inputs.length > 0)
    hard.push({ kind: 'builder_input', text: `only the builder can give ${inputs.join(', ')}`, next: `Ask the builder once for ${inputs.join(', ')}${save}.` });
  if (!ruleYes && looseFit(row, facts))
    hard.push({ kind: 'loose_fit', text: 'a loose fit: the project names none of the topics the program is for', next: 'Ask the builder whether it fits before drafting.' });
  else if (v.long_shot) hard.push({ kind: 'loose_fit', text: `a long shot: ${v.long_shot}`, next: 'Ask the builder whether to apply before drafting.' });
  const name = signInName(row);
  const browser: SendBlocker[] = name ? [{ kind: 'browser', text: `needs a ${name} sign-in: an agent with a browser signs in and sends` }] : [];
  const blockers: SendBlocker[] = [...hard.map(({ kind, text }) => ({ kind, text })), ...browser];
  const next = hard[0]?.next ?? (name ? `Sign in to ${name} in your browser, then draft from the fields, run track check and send.` : SEND_NOW);
  return { ready: hard.length === 0, blockers, next };
}

/** Review NB4: the hard blocker of a row another of the builder's agents claimed, or the builder held. */
const STOPPED: Record<'claimed' | 'held', SendBlocker & { next: string }> = {
  claimed: { kind: 'claimed', text: "another of the builder's agents started it", next: 'Leave it: another of the builder\'s agents is on it.' },
  held: { kind: 'held', text: 'the builder put it on hold', next: 'Leave it until the builder lifts the hold (track started).' },
};

/** A row's send state with it claimed or held first: never ready. A row with no state (flag off) gains none. Pure. */
export function stoppedState<T extends Partial<ReadyState>>(r: T, why: 'claimed' | 'held'): Partial<ReadyState> {
  if (r.ready === undefined) return {};
  const { kind, text, next } = STOPPED[why];
  return { ready: false, blockers: [{ kind, text }, ...(r.blockers ?? [])], next };
}
