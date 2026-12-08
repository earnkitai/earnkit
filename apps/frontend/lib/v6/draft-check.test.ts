/**
 * v3.8 E11 (plan item 7, cutover A8): the draft check (pure) and its storage and gate in track (`draft_check` on): an
 * agent's send without a passing check of the text sent is refused; a passing one is recorded with its final hash.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { upsertProgram } from '../v5/programs';
import { programFixture } from '../v5/fixtures/program';
import { track, trackAdvertised, TrackInput } from '../v5/track';
import { BuilderRecord, EMPTY_RECORD } from './record';
import { saveRecord, upsertBuilder } from './builders';
import { checkDraft, draftHash, numberValue } from './draft-check';
import { CHECK_FAILED, FINAL_NEEDED, NOT_CHECKED_TEXT, NO_CHECK } from './drafts';

after(() => sql().end());

const NOW = new Date('2026-11-24T09:00:00Z');
const REQS = [
  { key: 'project_name', label: 'Project name', type: 'text', required: true, from: 'project', kind: 'name', todo: 'a project name' },
  { key: 'pitch', label: 'Pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a pitch', max_chars: 200 },
] as const;
const program = (id = 'dc-grant') => programFixture({ id, title: 'Orbit Builder Grants', organizer: 'Orbit Labs', submission_requirements: REQS as never });
const record = BuilderRecord.parse({
  projects: [{ id: 'p1', name: 'Pip', live_url: 'https://pip.example', last_tier: { tier: 'live', line: 'Live', read_at: '2026-11-20', usage: '1,240 distinct senders the deployer did not fund in 90 days on Base' } }],
  traction: { waitlist: 300 },
  policy: { never_claim: ['backed by a16z'] },
});

test('a clean draft passes; traction is labelled verified or builder-stated', () => {
  const c = checkDraft(program(), { project_name: 'Pip', pitch: 'Pip for Orbit Builder Grants: 1,240 senders and 300 on the waitlist. https://pip.example' }, record, { now: NOW });
  assert.deepEqual(c.problems, []);
  assert.equal(c.pass, true);
  assert.deepEqual(c.traction.map((t) => [t.value, t.label]), [['1,240', 'verified'], ['300', 'builder_stated']]);
  assert.equal(c.hash, draftHash({ pitch: 'Pip for Orbit Builder Grants: 1,240 senders and 300 on the waitlist. https://pip.example', project_name: 'Pip' }));
});

test('it lists unsupported numbers and links, length, missing fields, filler, never-claim and an unnamed program', () => {
  const c = checkDraft(program(), {
    pitch: `Pip will revolutionize payments — 50k users, backed by a16z. See https://pip.example/deck ${'x'.repeat(150)}`,
    extra: 'hi',
  }, record, { now: NOW });
  const kinds = c.problems.map((p) => `${p.kind}:${p.detail}`);
  for (const k of ['missing:Project name is required', 'unknown_field:extra is not a field on this form', 'unsupported_link:https://pip.example/deck',
    'unsupported_number:50k', 'filler:revolutionize', 'filler:em dash', 'never_claim:backed by a16z', 'too_long:'])
    assert.ok(kinds.some((x) => x.startsWith(k)), `${k} in ${kinds.join(' | ')}`);
  assert.ok(kinds.some((x) => x.startsWith('program_not_named')));
  assert.equal(c.pass, false);
  // A proof link given with the check is supported.
  assert.equal(checkDraft(program(), { project_name: 'Pip', pitch: 'Orbit Labs: see https://pip.example/deck' }, record, { proof_links: ['https://pip.example/deck/'], now: NOW }).pass, true);
});

test('v3.9.1: a license or software version and an ISO date are not figures to support; a real figure still is', () => {
  const c = checkDraft(program(), { project_name: 'Pip', pitch: 'Pip for Orbit Builder Grants, under Apache-2.0 and GPL-3.0, on v2.1 (1.4.2), sent 2026-11-20.' }, record, { now: NOW });
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.traction, []);
  const bad = checkDraft(program(), { project_name: 'Pip', pitch: 'Pip for Orbit Builder Grants, under Apache-2.0, with 2.5k users, top-1.5% and MoM-12.5 growth.' }, record, { now: NOW });
  assert.deepEqual(bad.problems.map((p) => `${p.kind}:${p.detail}`), ['unsupported_number:2.5k', 'unsupported_number:1.5%', 'unsupported_number:12.5']);
});

test('numberValue reads written numbers', () => {
  assert.equal(numberValue('$5k'), 5000);
  assert.equal(numberValue('1,240'), 1240);
  assert.equal(numberValue('2.5M'), 2_500_000);
  assert.equal(numberValue('12%'), 12);
});

test('A8: off, nothing changes; on, an agent send without a passing check of the sent text is refused', async () => {
  const b = await upsertBuilder({ github_id: 660_000 + Math.floor(Math.random() * 30_000), login: 'drafty', name: null, avatar_url: null }, NOW);
  await saveRecord(b.id, { ...EMPTY_RECORD, ...record }, NOW);
  const [i] = await sql()`INSERT INTO installations (token_hash, builder_id) VALUES (${'dc-' + Math.random()}, ${b.id}) RETURNING id`;
  const c = { installationId: i.id as number, builderId: b.id, now: NOW };
  const id = `dc-${Math.random().toString(36).slice(2, 8)}`;
  await upsertProgram(program(id), 'file', NOW);
  assert.equal(trackAdvertised({}), TrackInput);
  const saved = process.env.EARNKIT_FLAGS;
  delete process.env.EARNKIT_FLAGS; // v3.8 flags-on suite: the "off" half asserts draft_check off; restored in finally
  assert.equal((await track(c, { action: 'check', program_id: id, fields: {} })).refused, true, 'off: action is unknown');

  process.env.EARNKIT_FLAGS = 'draft_check';
  try {
    const good = { project_name: 'Pip', pitch: 'Pip for Orbit Builder Grants: 1,240 senders.' };
    // A started row with no check: the send is refused.
    const id0 = `dc-${Math.random().toString(36).slice(2, 8)}`;
    await upsertProgram(program(id0), 'file', NOW);
    await track(c, { program_id: id0, status: 'started', project_id: 'p1' });
    assert.equal((await track(c, { program_id: id0, status: 'applied', project_id: 'p1', final: good })).agent_note, NO_CHECK);

    // v3.8 G-B E: with no row yet, the check starts the application itself and stores the draft on it.
    const bad = await track(c, { action: 'check', program_id: id, project_id: 'p1', fields: { project_name: 'Pip', pitch: 'We have 9,999 users.' } });
    assert.match(bad.agent_note, /Stored on the application/);
    assert.equal((await sql()`SELECT status FROM applications WHERE owner = ${`b:${b.id}`} AND program_id = ${id}`)[0].status, 'started');
    assert.equal(bad.check?.pass, false);
    // v3.9.5: the listed number says why, and the number rule is named.
    assert.match(bad.agent_note, /unsupported number \(9,999: looks like a traction figure \(users\) with no matching proof or record fact; add a proof item or record it, or remove it\)/);
    assert.match(bad.agent_note, /Number rule: a number passes as the form's option or question text/);
    assert.equal((await track(c, { program_id: id, status: 'applied', project_id: 'p1', final: good })).agent_note, CHECK_FAILED);

    const ok = await track(c, { action: 'check', program_id: id, fields: good });
    assert.equal(ok.check?.pass, true);
    assert.match(ok.agent_note, /Stored on the application/);
    const [row] = await sql()`SELECT draft_text, draft_check->>'hash' AS hash FROM applications WHERE owner = ${`b:${b.id}`} AND program_id = ${id}`;
    assert.deepEqual(row.draft_text, good);
    assert.equal(row.hash, draftHash(good));

    const noFinal = await track(c, { program_id: id, status: 'applied', project_id: 'p1' });
    assert.equal(noFinal.refused, true);
    assert.equal(noFinal.agent_note, FINAL_NEEDED);
    const other = await track(c, { program_id: id, status: 'applied', project_id: 'p1', final: { ...good, pitch: `${good.pitch} Edited.` } });
    assert.equal(other.agent_note, NOT_CHECKED_TEXT);
    assert.equal((await sql()`SELECT status FROM applications WHERE owner = ${`b:${b.id}`} AND program_id = ${id}`)[0].status, 'started');

    const sent = await track(c, { program_id: id, status: 'applied', project_id: 'p1', final: good });
    assert.equal(sent.refused, undefined, sent.agent_note);
    const [after] = await sql()`SELECT status, final_hash FROM applications WHERE owner = ${`b:${b.id}`} AND program_id = ${id}`;
    assert.deepEqual({ ...after }, { status: 'applied', final_hash: draftHash(good) });
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
});

test("the builder's own send is not gated", async () => {
  process.env.EARNKIT_FLAGS = 'draft_check';
  try {
    const [i] = await sql()`INSERT INTO installations (token_hash) VALUES (${'dc-' + Math.random()}) RETURNING id`;
    const id = `dc-${Math.random().toString(36).slice(2, 8)}`;
    await upsertProgram(program(id), 'file', NOW);
    const r = await track({ installationId: i.id as number, builderId: null, now: NOW }, { program_id: id, status: 'applied', submitted_by: 'builder' });
    assert.equal(r.refused, undefined, r.agent_note);
  } finally {
    delete process.env.EARNKIT_FLAGS;
  }
});

// v3.8 G-B N: production findings from 30 Nov 2026, against a record shaped like the owner's.
const owner = BuilderRecord.parse({
  person: { name: 'Jenil Thakker', x: 'jenilt', linkedin: 'https://www.linkedin.com/in/jenilthakker', location: 'Ahmedabad, Gujarat, India' },
  company: { name: 'EarnKit', jurisdiction: 'Delaware', incorporated: true, raised_usd: 2_650_000, stage: 'pre_launch' },
  projects: [{ id: 'earnkit', name: 'EarnKit', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' }],
});
const ownerReqs = [
  { key: 'pitch', label: 'Pitch', type: 'text', required: false, from: 'project', kind: 'one_liner' },
  { key: 'full_name', label: 'Full name', type: 'text', required: false, from: 'builder', kind: 'contact' },
  { key: 'residence', label: 'Country of residence', type: 'text', required: false, from: 'builder', kind: 'contact' },
  { key: 'company_country', label: 'Country of incorporation', type: 'text', required: false, from: 'builder', kind: 'contact' },
  { key: 'team_size', label: 'Team Size', type: 'choice', required: false, from: 'builder', kind: 'team_size', options: ['1–10', '11–25', '26+'] },
  { key: 'team_count', label: 'Team size', type: 'text', required: false, from: 'builder', kind: 'team_size' },
  { key: 'grant_amount', label: 'Requested grant amount (USDC)', type: 'text', required: false, from: 'builder', kind: 'use_of_funds' },
] as const;
const ownerProgram = programFixture({
  id: 'dc-owner', title: 'Orbit Builder Grants', organizer: 'Orbit Labs', reward: 'Grants from 500-20,000 USDC per project',
  description: 'Open to teams incorporated after 2019. Applications reviewed by December 15, 2026.', submission_requirements: ownerReqs as never,
});
const ownerCheck = (fields: Record<string, string>) => checkDraft(ownerProgram, { pitch: 'EarnKit for Orbit Builder Grants.', ...fields }, owner, { now: NOW });
const kinds = (c: ReturnType<typeof checkDraft>) => c.problems.map((p) => `${p.kind}:${p.detail}`);

test('G-B N (a): a stated place to live that is not the record\'s country contradicts it; the company\'s Delaware does not', () => {
  const c = ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. I live in the United States and build full time.' });
  const p = c.problems.find((x) => x.kind === 'contradicts_record');
  assert.ok(p, kinds(c).join(' | '));
  assert.equal(p.field, 'pitch');
  assert.equal(p.record_field, 'person.location');
  assert.equal(p.record_fact, 'Ahmedabad, Gujarat, India');
  assert.equal(c.pass, false);
  for (const ok of ['I live in Ahmedabad, India.', "I'm based in India.", 'EarnKit is a Delaware company and I live in Gujarat.', 'We are incorporated in Delaware, United States.', 'Our users live in the United States.', 'I live in the Bay Area.'])
    assert.deepEqual(kinds(ownerCheck({ pitch: `EarnKit for Orbit Builder Grants. ${ok}` })), [], ok);
  for (const bad of ["I'm based in the US.", 'I am located in Germany.', 'Based in San Francisco, USA, I build EarnKit.'])
    assert.ok(kinds(ownerCheck({ pitch: `EarnKit for Orbit Builder Grants. ${bad}` })).some((k) => k.startsWith('contradicts_record')), bad);
  // A field asking where the builder lives, not the company's place.
  assert.deepEqual(ownerCheck({ residence: 'United States' }).problems.map((p) => [p.kind, p.field, p.record_field]), [['contradicts_record', 'residence', 'person.location']]);
  assert.deepEqual(kinds(ownerCheck({ residence: 'India', company_country: 'United States' })), []);
  // No record location: nothing to contradict.
  const none = checkDraft(ownerProgram, { pitch: 'EarnKit for Orbit Builder Grants. I live in Germany.' }, { ...owner, person: { name: 'Jenil Thakker' } }, { now: NOW });
  assert.deepEqual(kinds(none), []);
});

test('#159: a builder who works from two countries: a draft placing them in either passes; a third is flagged', () => {
  const two = { ...owner, person: { ...owner.person, based_country: 'US', location: 'United States; also works from India' } };
  const check = (fields: Record<string, string>) => checkDraft(ownerProgram, { pitch: 'EarnKit for Orbit Builder Grants.', ...fields }, two, { now: NOW });
  for (const ok of ['I live in India.', "I'm based in the United States.", 'I live in Ahmedabad, India.', 'I am based in the US.'])
    assert.deepEqual(kinds(check({ pitch: `EarnKit for Orbit Builder Grants. ${ok}` })), [], ok);
  assert.deepEqual(kinds(check({ residence: 'India' })), []);
  assert.deepEqual(kinds(check({ residence: 'United States' })), []);
  const de = check({ pitch: 'EarnKit for Orbit Builder Grants. I live in Germany.', residence: 'Germany' }).problems.filter((p) => p.kind === 'contradicts_record');
  assert.deepEqual(de.map((p) => [p.field, p.record_field, p.record_fact]), [['pitch', 'person.location', 'United States; also works from India'], ['residence', 'person.location', 'United States; also works from India']]);
  // The word "us" in a location is not the United States.
  const nl = { ...owner, person: { ...owner.person, location: 'Amsterdam, Netherlands (ask us)' } };
  assert.ok(kinds(checkDraft(ownerProgram, { pitch: 'EarnKit for Orbit Builder Grants.', residence: 'United States' }, nl, { now: NOW })).some((k) => k.startsWith('contradicts_record')));
});

test('G-B N (a): a name, stage, raised amount or team size the record contradicts', () => {
  const name = ownerCheck({ full_name: 'John Smith' }).problems.find((p) => p.kind === 'contradicts_record');
  assert.deepEqual([name?.field, name?.record_field, name?.record_fact], ['full_name', 'person.name', 'Jenil Thakker']);
  assert.ok(kinds(ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. My name is John Smith.' })).some((k) => k.startsWith('contradicts_record')));
  assert.deepEqual(kinds(ownerCheck({ full_name: 'Jenil Thakker', pitch: 'EarnKit for Orbit Builder Grants. My name is Jenil.' })), []);
  // Another founder's name field is not the builder's.
  const founders = programFixture({ ...ownerProgram, id: 'dc-founders', submission_requirements: [
    { key: 'founder_name', label: 'Founder 1: Name', type: 'text', required: false, from: 'builder', kind: 'contact' },
    { key: 'founder_2_name', label: 'Founder 2: Name', type: 'text', required: false, from: 'builder', kind: 'contact' },
  ] as never });
  const f = checkDraft(founders, { founder_name: 'Ada Lovelace', founder_2_name: 'Grace Hopper' }, owner, { now: NOW });
  assert.deepEqual(f.problems.filter((p) => p.kind === 'contradicts_record').map((p) => p.field), ['founder_name']);

  const stage = ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. We are at the idea stage.' }).problems.find((p) => p.kind === 'contradicts_record');
  assert.deepEqual([stage?.record_field, stage?.record_fact], ['company.stage', 'pre_launch']);
  assert.deepEqual(kinds(ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. We are pre-launch.' })), []);
  assert.deepEqual(kinds(ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. We launched our private beta.' })), [], 'a beta launch is not the stage');

  const raised = ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. We have raised $500k so far.' }).problems.filter((p) => p.kind === 'contradicts_record');
  assert.deepEqual(raised.map((p) => [p.record_field, p.record_fact]), [['company.raised_usd', '2650000']]);
  assert.ok(kinds(ownerCheck({ pitch: "EarnKit for Orbit Builder Grants. We haven't raised any outside funding." })).some((k) => k.startsWith('contradicts_record')));
  for (const ok of ['We raised $2.65M.', 'We have raised $2,650,000 to date.', 'Coinvise raised $5M before.', 'We raised 20% more signups.'])
    assert.ok(!kinds(ownerCheck({ pitch: `EarnKit for Orbit Builder Grants. ${ok}` })).some((k) => k.startsWith('contradicts_record')), ok);

  const team = { ...owner, team: [{ name: 'Jenil Thakker', role: 'founder' }] };
  const t = checkDraft(ownerProgram, { pitch: 'EarnKit for Orbit Builder Grants. We are a team of 4 engineers.' }, team, { now: NOW });
  assert.ok(t.problems.some((p) => p.kind === 'contradicts_record' && p.record_field === 'team'), kinds(t).join(' | '));
  assert.ok(!checkDraft(ownerProgram, { pitch: 'EarnKit for Orbit Builder Grants. We are a team of 1.' }, team, { now: NOW }).problems.some((p) => p.kind === 'contradicts_record'));
});

test('G-B N (b): an X or Telegram link of a record handle or of the project\'s or company\'s own account is supported', () => {
  for (const link of ['https://x.com/jenilt', 'https://twitter.com/JenilT/', 'https://x.com/EarnKitAI', 'https://x.com/earnkit', 'https://t.me/jenilt', 'https://t.me/earnkit_ai'])
    assert.deepEqual(kinds(ownerCheck({ pitch: `EarnKit for Orbit Builder Grants. ${link}` })), [], link);
  for (const link of ['https://x.com/someoneelse', 'https://x.com/jenilt/status/123', 'https://t.me/randomgroup', 'https://x.com/notearnkitfan'])
    assert.ok(kinds(ownerCheck({ pitch: `EarnKit for Orbit Builder Grants. ${link}` })).includes(`unsupported_link:${link}`), link);
});

test('G-B N (b): a form option or a team-size range, a year the record or program holds, an ask inside the stated range', () => {
  assert.deepEqual(kinds(ownerCheck({ team_size: '1–10' })), []);
  assert.deepEqual(kinds(ownerCheck({ team_size: '1-10' })), []);
  assert.deepEqual(kinds(ownerCheck({ team_count: '1-10' })), []);
  assert.ok(kinds(ownerCheck({ team_count: '50-100' })).some((k) => k.startsWith('unsupported_number')));

  const withYear = { ...owner, company: { ...owner.company, raised_from: 'Incorporated in Delaware in 2021, seed from angels.' } };
  const y = checkDraft(ownerProgram, { pitch: 'EarnKit for Orbit Builder Grants. EarnKit was incorporated on March 10, 2021.' }, withYear, { now: NOW });
  assert.deepEqual(kinds(y), []);
  // v3.9.5: a year is never a traction figure; with an identity word it is the builder's identity fact (dates).
  assert.deepEqual(y.traction, [{ field: 'pitch', value: '2021', label: 'builder_stated', kind: 'identity_fact', rule: 'dates' }], 'a year is not traction');
  assert.deepEqual(kinds(ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. Incorporated after 2019, we ship by 2026.' })), []);
  // v3.9.5: a founding year the builder states is an identity fact, whether or not the record holds it (main flagged it).
  assert.deepEqual(kinds(ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants. Incorporated in 2017.' })), []);

  assert.deepEqual(kinds(ownerCheck({ grant_amount: '10000' })), []);
  assert.deepEqual(kinds(ownerCheck({ grant_amount: '$20,000 USDC' })), []);
  assert.deepEqual(kinds(ownerCheck({ grant_amount: '50000' })), ['unsupported_number:50000']);
  assert.deepEqual(kinds(ownerCheck({ pitch: 'EarnKit for Orbit Builder Grants: 10000 users.' })), ['unsupported_number:10000']);
  const capped = { ...owner, policy: { ...owner.policy, max_ask_usd: 5000 } };
  assert.deepEqual(kinds(checkDraft(ownerProgram, { pitch: 'Orbit Labs', grant_amount: '10000' }, capped, { now: NOW })), ['unsupported_number:10000']);
});
