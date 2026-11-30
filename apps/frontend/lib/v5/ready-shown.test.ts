/**
 * v3.8 G-B H: the default view names every ready program the yes covers. G-B: EarnKit's find had 6 ready programs and
 * 3 step programs; the builder text numbered 3 ready rows, then the 3 step rows, and closed "Say yes and I apply to all
 * 6": Ink Spark, soonami and Arbitrum Mentorship were only in the agent's "Not shown to the builder" lines.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attendGap, numbered, replyParts } from './reply';
import type { FindReply, GapProgram, ReadyProgram } from './find';
import type { Ledger } from './ledger';
import { withFlagPreview } from './flags';
import { withoutFlag } from './fixtures/flags';

type R = Omit<FindReply, 'show_to_builder' | 'agent_note'>;
const id = (t: string) => t.toLowerCase().replace(/\W+/g, '-');
const ready = (title: string, over: Partial<ReadyProgram> = {}): ReadyProgram => ({
  program_id: id(title), title, money: '$1K', max_award_usd: 1000, category: 'grant', closes_at: null, closes_in: null, long_shot: null,
  in_person: false, submission_url: 'https://example.com/apply', fields: [], filled: 0, facts_from_repo: 0, repo_required: 0, from_record: 0,
  need_you: [], total: 1, needs: [], setup: [], rules: [], n: 0, ...over,
});
const gap = (title: string, over: Partial<GapProgram> = {}): GapProgram => ({
  program_id: id(title), title, money: '$1K', max_award_usd: 1000, category: 'grant', closes_at: null,
  gap: { kind: 'chain', item: 'chain:arc', what: 'deploy the contract on Arc', effort: 'hours', agent_can: false },
  also: [], rules: [], in_person: false, setup: [], n: 0, ...over,
});
const LEDGER0: Ledger = { applied: 0, asked_usd: 0, won: 0, won_usd: 0, won_other: [], won_no_amount: 0, pending: 0, rejected: 0, skipped: 0, closing_soon: [] };
const base = (over: Partial<R>): R => {
  const r: R = {
    since: { from: null, new: [], changed: [], closing: [] }, ready: [], gaps: [], ledger: LEDGER0, ask_outcome: [], as_reported: false,
    linked: true, record_missing: [], blockers: [], evidence_summary: null, applied_overnight: [], released: [], auto_apply: false, linked_notice: null,
    ...over,
  };
  return { ...r, ...numbered(r.ready, r.gaps, attendGap) };
};

const SIX = ['Reddit Game', 'Delphi Arena', 'Terminal 3 Grant', 'Ink Spark', 'soonami Venturethon', 'Arbitrum Mentorship'];
const GB = base({
  ready: [...SIX.map((t) => ready(t)), ready('X Layer TapeOut', { in_person: true }), ready('Build with AI', { in_person: true })],
  gaps: [
    gap('Base Ecosystem Fund', { gap: { kind: 'rule', item: 'rule:base', what: 'a seed startup that chooses Base as its home', effort: 'minutes', agent_can: false } }),
    gap('Arbitrum Security', { gap: { kind: 'repo', item: 'contract_address', what: 'a contract address', effort: 'minutes', agent_can: false } }),
    gap('FLOSS Fund'),
  ],
});
const NOW = new Date('2026-11-30T00:50:00Z');

test('G-B H repro: with copy_v38, all 6 ready rows are numbered ahead of the step rows, and none is only in the agent lines', () => {
  const p = withFlagPreview(true, () => replyParts(GB, true, NOW));
  const lines = p.text.split('\n');
  SIX.forEach((t, i) => assert.ok(lines.some((l) => l.startsWith(`${i + 1}. ${t} `)), `${t} as row ${i + 1}:\n${p.text}`));
  assert.ok(!p.hidden.some((h) => SIX.some((t) => h.includes(t))), p.hidden.join('\n'));
  assert.equal(lines.at(-1), 'Say yes and I apply to all 6.');
  assert.ok(lines.filter((l) => l.trim() !== '').length <= 10, p.text);
});

test('G-B H: ready rows past the room are still counted on the more line, never dropped', () => {
  const twelve = base({ ready: Array.from({ length: 12 }, (_, i) => ready(`Grant ${String.fromCharCode(65 + i)}`)) });
  const p = withFlagPreview(true, () => replyParts(twelve, true, NOW));
  const shown = p.text.split('\n').filter((l) => /^\d+\. Grant /.test(l)).length;
  assert.ok(shown > 3, p.text);
  assert.equal(shown + p.more, 12, p.text);
  assert.ok(p.text.split('\n').filter((l) => l.trim() !== '').length <= 10, p.text);
});

test('G-B H: copy_v38 off keeps the 3 ready rows of main', async () => {
  const p = await withoutFlag('copy_v38', () => replyParts(GB, true, NOW));
  const lines = p.text.split('\n');
  assert.ok(lines.some((l) => l.startsWith('3. Terminal 3 Grant ')), p.text);
  assert.ok(!lines.some((l) => /^\d+\. Ink Spark /.test(l)), p.text);
  assert.ok(p.hidden.some((h) => h.includes('Ink Spark')), p.hidden.join('\n'));
});
