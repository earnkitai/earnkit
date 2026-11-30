/**
 * v3.9 proof-first (#159, `proof_first`): proof items in the record (who may set what), the draft check's
 * `unproven_claim`, labels and proof list, the brief leading with proof, and every reply equal to main's with the flag off.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { EMPTY_RECORD, filledItems, mergeRecord, parseRecord, type BuilderRecord } from './record';
import { proofId, proofOrder, type ProofItem } from './proof';
import { checkDraft } from './draft-check';
import { unprovenClaims } from './draft-facts';
import { answerBrief, PROOF_LENGTH, PROOF_STYLE, STYLE_CONTRACT } from './answer-brief';
import { recordAdvertised, RecordAdvertised, recordSummary, refusedWords } from './record-tool';
import { RECORD_DESCRIPTION, recordDescription } from '../v5/tool-text';
import { DRAFT_TRACK_TEXT, PROOF_TRACK_TEXT, trackDescription } from '../v5/track';
import { programFixture } from '../v5/fixtures/program';

const NOW = new Date('2026-11-30T12:00:00Z');
const before = process.env.EARNKIT_FLAGS;
afterEach(() => {
  process.env.EARNKIT_FLAGS = before;
});
const on = () => {
  process.env.EARNKIT_FLAGS = 'proof_first,draft_check';
};
const off = () => {
  process.env.EARNKIT_FLAGS = 'draft_check';
};
const agent = (patch: unknown, cur: BuilderRecord = EMPTY_RECORD) => mergeRecord(cur, patch, 'agent', NOW);
const NPM = { kind: 'downloads', claim: '1,240 npm downloads in 30 days', value: 1240, source_url: 'https://www.npmjs.com/package/pip' };
/** EarnKit's own item, as PR3's read writes it (never through a patch). */
const checked = (p: Omit<ProofItem, 'id' | 'how_known' | 'set_at'>): ProofItem => ({ ...p, id: proofId(p), how_known: 'source_checked', set_at: NOW.toISOString() });

test('proofOrder: checked, then collected, then stated; within each, kind as listed (revenue first)', () => {
  const items = [
    { kind: 'repo', how_known: 'agent_collected' }, { kind: 'release', how_known: 'source_checked' },
    { kind: 'revenue', how_known: 'builder_stated' }, { kind: 'downloads', how_known: 'source_checked' }, { kind: 'users', how_known: 'agent_collected' },
  ] as const;
  assert.deepEqual(proofOrder(items).map((p) => `${p.how_known}:${p.kind}`), [
    'source_checked:downloads', 'source_checked:release', 'agent_collected:users', 'agent_collected:repo', 'builder_stated:revenue',
  ]);
  assert.equal(proofId({ kind: 'users', source_url: 'https://a.example' }), proofId({ kind: 'users', source_url: 'https://a.example', claim: 'other words' }));
});

test('flag off: proof is not a field, and get carries no proof', () => {
  off();
  const m = agent({ proof: [NPM] });
  assert.deepEqual(m.changed, []);
  assert.deepEqual(m.problems, ['proof: not a field']);
  assert.equal('proof' in recordSummary(EMPTY_RECORD).facts, false);
});

test('flag off: a stored proof still parses (the schema ships unflagged)', () => {
  off();
  const r = parseRecord({ proof: [checked({ kind: 'release', claim: '4 releases on GitHub', source_url: 'https://github.com/a/pip/releases' })] });
  assert.equal(r.proof.length, 1);
  assert.equal(r.proof[0].how_known, 'source_checked');
});

test('an agent item is agent_collected; a builder item is builder_stated; source_checked from a patch is refused', () => {
  on();
  const a = agent({ proof: [{ ...NPM, how_known: 'agent_collected' }] });
  assert.deepEqual(a.problems, []);
  assert.equal(a.record.proof[0].how_known, 'agent_collected');
  assert.equal(a.record.proof[0].id, proofId(NPM));
  assert.equal(a.record.proof[0].set_at, NOW.toISOString());
  assert.deepEqual(a.changed, [`proof.${proofId(NPM)}`]);
  assert.equal(a.record.meta[`proof.${proofId(NPM)}`], undefined);
  const b = mergeRecord(EMPTY_RECORD, { proof: [{ kind: 'users', claim: '40 teams use it daily' }] }, 'builder', NOW);
  assert.deepEqual(b.problems, []);
  assert.equal(b.record.proof[0].how_known, 'builder_stated');
  const c = agent({ proof: [{ ...NPM, how_known: 'source_checked' }] });
  assert.deepEqual(c.record.proof, []);
  assert.deepEqual(c.problems, ['proof.how_known: set by EarnKit only']);
  assert.equal(refusedWords(c.problems[0]), 'source checked proof is set by EarnKit only');
});

test('an agent item needs a link unless the builder stated it; a bad link or kind is refused by itself', () => {
  on();
  const m = agent({ proof: [{ kind: 'users', claim: '300 users' }, { kind: 'users', claim: '300 users', how_known: 'builder_stated' }, { kind: 'fame', claim: 'x', source_url: 'https://a.example' }, { ...NPM, source_url: 'http://insecure.example' }] });
  assert.equal(m.record.proof.length, 1);
  assert.equal(m.record.proof[0].how_known, 'builder_stated');
  assert.equal(m.problems.length, 3);
  assert.ok(m.problems[0].startsWith('proof.source_url: '), m.problems[0]);
  assert.equal(refusedWords(m.problems[0]), 'proof link was not valid');
});

test('upsert by id replaces, the same item is no change, remove by id drops it; EarnKit\'s items stay', () => {
  on();
  const first = agent({ proof: [NPM] }).record;
  const again = agent({ proof: [NPM] }, first);
  assert.deepEqual(again.changed, []);
  const newer = agent({ proof: [{ ...NPM, claim: '1,500 npm downloads in 30 days', value: 1500 }] }, first);
  assert.equal(newer.record.proof.length, 1);
  assert.equal(newer.record.proof[0].value, 1500);
  const gone = agent({ proof: [{ id: proofId(NPM), kind: 'downloads', remove: true }] }, newer.record);
  assert.deepEqual(gone.record.proof, []);
  assert.deepEqual(agent({ proof: [{ id: 'ffffffffffffffff', kind: 'users', remove: true }] }).problems, ['proof: no such proof item']);
  const own = parseRecord({ proof: [checked({ kind: 'downloads', claim: '1,240 npm downloads in 30 days', source_url: NPM.source_url })] });
  const over = agent({ proof: [NPM, { id: own.proof[0].id, kind: 'downloads', remove: true }] }, own);
  assert.equal(over.record.proof[0].how_known, 'source_checked');
  assert.deepEqual(over.problems, ['proof.how_known: set by EarnKit only', 'proof.how_known: set by EarnKit only']);
});

test('record get carries proof in proofOrder; each item counts as one held item', () => {
  on();
  const r = parseRecord({ proof: [
    { ...NPM, id: proofId(NPM), how_known: 'agent_collected', set_at: NOW.toISOString() },
    checked({ kind: 'release', claim: '4 releases on GitHub', source_url: 'https://github.com/a/pip/releases' }),
  ] });
  assert.deepEqual(recordSummary(r).facts.proof?.map((p) => p.kind), ['release', 'downloads']);
  assert.equal(filledItems(r), 2);
});

const REQS = [{ key: 'pitch', label: 'Pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a pitch' }] as const;
const program = programFixture({ id: 'pf-grant', title: 'Orbit Builder Grants', organizer: 'Orbit Labs', submission_requirements: REQS as never });

test('unproven_claim: "we have 300 paying customers" with no revenue proof fails; an item of the kind passes, labelled with its link', () => {
  on();
  const text = 'Orbit Builder Grants: we have 300 paying customers.';
  const bare = checkDraft(program, { pitch: text }, EMPTY_RECORD, { now: NOW });
  assert.equal(bare.pass, false);
  const u = bare.problems.find((p) => p.kind === 'unproven_claim');
  assert.equal(u?.proof_kind, 'revenue');
  assert.deepEqual(bare.proof, []);
  const rev = { kind: 'revenue', claim: '300 paying customers on Stripe', value: 300, source_url: 'https://dashboard.stripe.example/report' };
  const rec = agent({ proof: [rev] }).record;
  const c = checkDraft(program, { pitch: `${text} ${rev.source_url}` }, rec, { now: NOW });
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.traction, [{ field: 'pitch', value: '300', label: 'agent_collected', source_url: rev.source_url, proof_id: proofId(rev) }]);
  assert.deepEqual(c.proof, [{ id: proofId(rev), kind: 'revenue', claim: rev.claim, source_url: rev.source_url, how_known: 'agent_collected', used: true }]);
});

test('unproven_claim reads first-person claims only, narrowly', () => {
  const none: { kind: 'users' }[] = [];
  assert.deepEqual(unprovenClaims({ a: 'Ethereum has 1M users. Stripe made $10M in revenue.' }, none), []);
  assert.deepEqual(unprovenClaims({ a: 'We built a wallet that helps people pay. Our team ships weekly.' }, none), []);
  assert.deepEqual(unprovenClaims({ a: "We're live on mainnet and have 1,200 users." }, none).map((c) => c.proof_kind), ['users', 'live_site']);
  assert.deepEqual(unprovenClaims({ a: 'I previously built and sold a payments startup.' }, none).map((c) => c.proof_kind), ['team_work']);
  assert.deepEqual(unprovenClaims({ a: 'Our CLI has 5k downloads.' }, none).map((c) => c.proof_kind), ['downloads']);
  assert.deepEqual(unprovenClaims({ a: 'We have 1,200 users.' }, [{ kind: 'onchain' as never }]), []);
});

test('flag off: the check has no proof list and no unproven_claim', () => {
  off();
  const c = checkDraft(program, { pitch: 'Orbit Builder Grants: we have 300 paying customers.' }, EMPTY_RECORD, { now: NOW });
  assert.equal('proof' in c, false);
  assert.equal(c.problems.some((p) => p.kind === 'unproven_claim'), false);
});

test('the brief for traction, team, why_you and past_work leads with proof, in proofOrder, shorter; other kinds unchanged', () => {
  on();
  const r = parseRecord({ projects: [{ id: 'pip', name: 'Pip' }], proof: [
    { ...NPM, id: proofId(NPM), how_known: 'agent_collected', set_at: NOW.toISOString() },
    checked({ kind: 'live_site', claim: 'pip.example loads', source_url: 'https://pip.example' }),
    checked({ kind: 'release', claim: '4 releases on GitHub', source_url: 'https://github.com/a/pip/releases' }),
  ] });
  const facts = { repo_url: null, live_url: null, chains: [], first_commit_at: null };
  const t = answerBrief('traction', r, facts);
  assert.deepEqual(t.use.slice(0, 2), ['Proof (source checked): pip.example loads, https://pip.example', "Proof (collected by the builder's agent): 1,240 npm downloads in 30 days, https://www.npmjs.com/package/pip"]);
  assert.equal(t.length, PROOF_LENGTH);
  assert.equal(t.style, `${STYLE_CONTRACT} ${PROOF_STYLE}`);
  assert.equal(answerBrief('team', r, facts).use[0], 'Proof (source checked): 4 releases on GitHub, https://github.com/a/pip/releases');
  const p = answerBrief('problem', r, facts);
  off();
  assert.deepEqual(p, answerBrief('problem', r, facts));
  assert.equal(answerBrief('traction', r, facts).use.some((l) => l.startsWith('Proof')), false);
});

test('flag off: the record and track tool text and schema are main\'s; on, they add proof', () => {
  off();
  assert.equal(recordDescription(), RECORD_DESCRIPTION);
  assert.equal(recordAdvertised(), RecordAdvertised);
  assert.equal(trackDescription().includes(PROOF_TRACK_TEXT), false);
  on();
  assert.ok(recordDescription().startsWith(RECORD_DESCRIPTION) && recordDescription().length > RECORD_DESCRIPTION.length);
  assert.ok(trackDescription().endsWith(DRAFT_TRACK_TEXT + PROOF_TRACK_TEXT));
  const json = JSON.stringify(z.toJSONSchema(recordAdvertised()));
  assert.ok(json.includes('"proof"') && !json.includes('source_checked'));
  for (const s of [recordDescription(), trackDescription()]) {
    assert.equal(s.includes('—'), false);
    assert.equal(/proof_first|token/i.test(s), false);
  }
});
