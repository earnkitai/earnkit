/**
 * v3.9.2 (dogfood 2026-12-06): the apply-flow fixes. A ready row says what still stops the agent's send (`apply_ready`);
 * prose answers are the agent's to draft (`apply_ready`); the record keeps a personal website the draft check accepts;
 * an email program says the agent sends it when the record lets it; Base Ecosystem Fund is no fit for a chainless
 * project. The ledger's money (asked vs up to) is in ledger.test.ts.
 * Design: docs/design-docs-and-implementation-plans/v3.9.2-apply-flow-friction.md.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { ProgramFile } from '../v5/program-file';
import type { ProgramRow } from '../v5/programs';
import { upsertProgram } from '../v5/programs';
import { programFixture } from '../v5/fixtures/program';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { prefill, RECORD_DRAFT } from '../v5/prefill';
import { reportOnlyFacts, type RepoFacts } from '../v5/repo-facts';
import { parseProject } from '../v5/project-input';
import { evaluate } from '../v5/eligibility';
import { AGENT_EMAILS, BUILDER_SUBMITS, track } from '../v5/track';
import { ME_LABELS } from '../v5/site-copy';
import { EMPTY_RECORD, mergeRecord, parseRecord, type BuilderRecord } from './record';
import { RecordAdvertised } from './record-tool';
import { checkDraft } from './draft-check';
import { ownHandles, ownLink } from './draft-facts';
import { blockersOf, builderPresses, byEmail, missingFor, optionalFor } from './find-record';
import { readyState, SEND_NOW, stoppedState } from './ready-state';
import { deleteBuilder, getRecord, saveRecord, upsertBuilder } from './builders';

after(() => sql().end());

const NOW = new Date('2026-12-06T12:00:00Z');

/** Runs `fn` with EARNKIT_FLAGS exactly `flags`, put back after, so both suites read the same. */
async function withFlags<T>(flags: string, fn: () => T | Promise<T>): Promise<T> {
  const saved = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = flags;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
}

const row = (file: ProgramRow['file']): ProgramRow => ({ id: file.id, file, source: 'file', created_at: NOW, updated_at: NOW, verified_at: null, stale_since: null });
const fromFile = (slug: string): ProgramRow =>
  row(ProgramFile.parse(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../programs', `${slug}.json`), 'utf8'))));

const parsed = parseProject({ name: 'EarnKit', description: 'Helps independent developers get funded: grants, hackathons and bounties for open source builders.', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' });
assert.ok(parsed.ok);
const facts: RepoFacts = reportOnlyFacts(parsed.project);

const owner: BuilderRecord = parseRecord({
  person: { name: 'Jenil Thakker', email: 'j@earnkit.com', website: 'https://jenil.com' },
  projects: [{ id: 'earnkit', name: 'EarnKit', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' }],
});
const rec = { record: owner, projectId: 'earnkit', verifiedUsage: null };
const stateOf = (r: ProgramRow, record: BuilderRecord | null = owner, v: { long_shot: string | null } = { long_shot: null }) => {
  const p = prefill(r, facts, record ? { record, projectId: 'earnkit', verifiedUsage: null } : null);
  return readyState(r, v, facts, record, p.fields, p.need_you);
};

// Item 1: ready means sendable now.

const devpost = row(programFixture({
  id: 'af-devpost', title: 'Cloud Build Hackathon', sign_in: 'platform', platform_name: 'Devpost', needs: ['demo_video'],
  submission_requirements: [
    { key: 'project_name', label: 'Project name', type: 'text', required: true, from: 'project', kind: 'name', todo: 'a project name' },
    { key: 'video', label: 'Demo video', type: 'url', required: true, from: 'builder', kind: 'demo_video', todo: 'a demo video' },
  ] as never,
}));

test('v3.9.2 item 1: a Devpost program needing a demo video is not ready; the video is a named asset blocker, the sign-in a browser step', () =>
  withFlags('apply_ready', () => {
    const s = stateOf(devpost);
    assert.equal(s.ready, false);
    assert.deepEqual(s.blockers.map((b) => b.kind), ['asset', 'browser']);
    assert.equal(s.blockers[0].text, 'needs a demo video link in the record');
    assert.equal(s.blockers[1].text, 'needs a Devpost sign-in: an agent with a browser signs in and sends');
    assert.equal(s.next, 'Ask the builder for a demo video link once and save it with record.');
    // With the video in the record, it is ready with a browser step, not blocked.
    const withVideo = parseRecord({ ...owner, docs: { demo_video_url: 'https://youtu.be/abc' } });
    const ok = stateOf(devpost, withVideo);
    assert.equal(ok.ready, true);
    assert.deepEqual(ok.blockers.map((b) => b.kind), ['browser']);
    assert.equal(ok.next, 'Sign in to Devpost in your browser, then draft from the fields, run track check and send.');
  }));

test('v3.9.2 item 1: a program the builder presses submit on, or an in-person one, is not ready for the agent', () =>
  withFlags('apply_ready', () => {
    const click = row(programFixture({ id: 'af-click', submit: 'builder' }));
    const s = stateOf(click);
    assert.equal(s.ready, false);
    assert.deepEqual(s.blockers.map((b) => b.kind), ['builder_click']);
    const none = stateOf(click, parseRecord({ ...owner, policy: { agent_may_submit: false } }));
    assert.equal(none.blockers[0].text, 'the record says the agent may not submit');
    const attend = stateOf(row(programFixture({ id: 'af-attend', in_person: true })));
    assert.deepEqual(attend.blockers.map((b) => b.kind), ['in_person']);
    // Nothing in the way: ready, and the next step is the send.
    const plain = stateOf(row(programFixture({ id: 'af-plain' })));
    assert.deepEqual(plain, { ready: true, blockers: [], next: SEND_NOW });
  }));

test('v3.9.2 item 1: a below-threshold fit is not ready: a keyword rule the project names nowhere, or a long shot; a rule the builder confirmed is no loose fit (NB3)', () =>
  withFlags('apply_ready', () => {
    const game = row(programFixture({ id: 'af-game', title: 'Game of the Day', eligibility: [{ kind: 'rule', note: 'a game built on Reddit Devvit', keywords: ['game', 'devvit', 'reddit'] }] as never }));
    const s = stateOf(game);
    assert.equal(s.ready, false);
    assert.deepEqual(s.blockers.map((b) => b.kind), ['loose_fit']);
    assert.equal(s.next, 'Ask the builder whether it fits before drafting.');
    // Review NB3: the builder said it fits (rule_yes): ready.
    const p = prefill(game, facts, rec);
    assert.deepEqual(readyState(game, { long_shot: null }, facts, owner, p.fields, p.need_you, true), { ready: true, blockers: [], next: SEND_NOW });
    const odds = stateOf(row(programFixture({ id: 'af-odds' })), owner, { long_shot: 'many apply, few are taken' });
    assert.deepEqual(odds.blockers, [{ kind: 'loose_fit', text: 'a long shot: many apply, few are taken' }]);
    assert.equal(odds.ready, false);
  }));

test('v3.9.2 item 1: a personal fact only the builder has is a builder_input blocker', () =>
  withFlags('apply_ready', () => {
    const phone = row(programFixture({ id: 'af-phone', submission_requirements: [
      { key: 'phone', label: 'Phone number', type: 'text', required: true, from: 'builder', kind: 'contact', todo: 'a phone number' },
    ] as never }));
    const s = stateOf(phone);
    assert.deepEqual(s.blockers, [{ kind: 'builder_input', text: 'only the builder can give a phone number' }]);
    assert.equal(s.next, 'Ask the builder once for a phone number and save it with record.');
    assert.equal(s.ready, false);
  }));

// Item 2: prose answers are the agent's.

test('v3.9.2 item 2: linked, prose answers the record lacks are the agent\'s to draft, never "need you"; personal facts stay the builder\'s', () => {
  const base = fromFile('base-ecosystem-fund');
  const bare = parseRecord({ person: { name: 'Jenil Thakker' }, projects: owner.projects });
  const ctx = { record: bare, projectId: 'earnkit', verifiedUsage: null };
  const on = withFlags('apply_ready,draft_check', () => prefill(base, facts, ctx));
  return on.then((p) => {
    const from = (k: string) => p.fields.find((f) => f.key === k)!;
    for (const k of ['problem', 'why_idea', 'founder_experience', 'on_base', 'why_bef']) {
      assert.equal(from(k).from, 'agent', k);
      assert.ok(from(k).sources!.includes(RECORD_DRAFT), k);
    }
    // Only the builder can give these: their handles, runway and fundraising goals (an `other` the file marks theirs).
    for (const k of ['founder_telegram', 'founder_linkedin', 'runway', 'fundraising_goals', 'raised_capital']) assert.equal(from(k).from, 'builder', k);
    for (const n of ['problem statement', 'the reason for this idea', "the founder's past experience"]) assert.ok(!p.need_you.includes(n), `${n} in ${p.need_you.join(' | ')}`);
    assert.ok(p.need_you.includes("the founder's Telegram handle"), p.need_you.join(' | '));
  });
});

test('v3.9.2 item 2: flag off, a linked prose answer is still the builder\'s (main\'s behaviour)', () =>
  withFlags('', () => {
    const futo = fromFile('futo-microgrants');
    const p = prefill(futo, facts, rec);
    assert.equal(p.fields[0].from, 'builder');
    const on = withFlags('apply_ready,draft_check', () => prefill(futo, facts, rec));
    return on.then((q) => {
      assert.equal(q.fields[0].from, 'agent');
      assert.deepEqual(q.need_you, []);
    });
  }));

test('v3.9.2 item 2: record_missing no longer lists the answers; they are optional hints', async () => {
  const rows = [fromFile('base-ecosystem-fund'), fromFile('futo-microgrants')];
  const bare = parseRecord({ person: { name: 'Jenil Thakker', email: 'j@earnkit.com' }, projects: owner.projects });
  const off = await withFlags('', () => missingFor(rows, bare, false, true));
  assert.ok(off.some((m) => m.includes('on the problem')), off.join(' | '));
  const on = await withFlags('apply_ready,draft_check', () => missingFor(rows, bare, false, true));
  assert.ok(!on.some((m) => /an (approved )?answer on/.test(m)), on.join(' | '));
  const hints = optionalFor(rows, bare);
  for (const k of ['the problem', 'the solution', 'why you', 'the team']) assert.ok(hints.some((h) => h.endsWith(`on ${k}`)), `${k} in ${hints.join(' | ')}`);
});

test('v3.9.2 NB4: a claimed or held row is never ready; unlinked, nothing says "save it with record"', () =>
  withFlags('apply_ready', () => {
    const plain = stateOf(row(programFixture({ id: 'af-hold' })));
    assert.deepEqual(stoppedState(plain, 'held'), { ready: false, blockers: [{ kind: 'held', text: 'the builder put it on hold' }], next: 'Leave it until the builder lifts the hold (track started).' });
    assert.equal(stoppedState(plain, 'claimed').blockers![0].kind, 'claimed');
    assert.deepEqual(stoppedState({}, 'held'), {}, 'flag off: no state gained');
    assert.equal(stateOf(devpost, null).next, 'Ask the builder for a demo video link once.');
  }));

test('v3.9.2 B1: builder-only facts stay the builder\'s: the ask amount, numbers, dates, names and contacts, places, accounts', () =>
  withFlags('apply_ready,draft_check', () => {
    const fromOf = (slug: string, key: string) => prefill(fromFile(slug), facts, rec).fields.find((f) => f.key === key)!.from;
    for (const [slug, key] of [
      ['otf-internet-freedom-fund', 'funding_needed'], ['sovereign-tech-fund', 'cost_eur'], ['sovereign-tech-fund', 'hours'], ['sovereign-tech-fund', 'months'],
      ['arbitrum-stablecoin-growth-program', 'usdg_target'], ['lido-lego-grants', 'details'], ['arbitrum-security-program', 'equity_split'],
      ['arbitrum-security-program', 'city'], ['arbitrum-security-program', 'started'], ['ethereum-security-subsidy-program', 'country'],
      ['github-secure-open-source-fund', 'security_training'], ['arbitrum-security-program', 'other_founders'], ['meta-vr-start-competition-2026', 'team'],
      ['arbitrum-mentorship-cohort-2', 'founding_team'], ['arbitrum-security-program', 'completion_date'], ['ethereum-security-subsidy-program', 'audit_deadline'],
      ['solana-foundation-grants', 'program_id'],
    ]) assert.equal(fromOf(slug, key), 'builder', `${slug}.${key}`);
  }));

/**
 * v3.9.2 review B1: every catalog field a linked record moves from the builder to the agent (`apply_ready` with
 * `draft_check`), by program. Each is a narrative answer the agent drafts and track check reads. A new one needs sign-off:
 * add it here only once it is real narrative, never a number, a date, a name, a contact, a place or an account.
 */
const AGENT_DRAFTED: Record<string, string> = {
  // v3.9.3: 16VC's narrative answers; the requested amount, the minimum, the budget lines and why_grant stay the builder's.
  '16vc-founder-grants-2027': 'problem solution customers different challenge use_of_funds milestones_90 why_16vc smaller_priorities',
  'arbitrum-mentorship-cohort-2': 'status_and_six_months',
  'arbitrum-security-program': 'problem_solution audit_scope competition',
  'arbitrum-stablecoin-growth-program': 'description usdg_use',
  'arc-microgrants-studio': 'description',
  'arc-microgrants': 'description',
  'avalanche-team1-mini-grants': 'summary milestones why_grant',
  'base-builder-grants': 'founding_team gtm_plan',
  'base-ecosystem-fund': 'founder_experience problem why_idea on_base why_bef',
  'circle-developer-grants': 'business roadmap milestones',
  'codegeist-2026': 'explanation description',
  'colosseum-eternal': 'team_background other_context',
  'colosseum-worlds-fair': 'chains_and_tools team gtm past_development',
  'entrepreneurs-first-us': 'about_you most_impressive obsessed_with',
  'ethereum-security-subsidy-program': 'description problem insight ethereum_value other_chains censorship_resistance open_source privacy security validation security_measures why_audit past_work milestones',
  'filecoin-open-grants': 'summary impact outcomes adoption roadmap maintenance experience',
  'futo-microgrants': 'application_email',
  'github-secure-open-source-fund': 'project license external_impact ecosystem_impact security_issues use_of_funds',
  'goose-grant-program': 'proposal',
  'herodevs-sustainability-fund': 'first_release_year',
  'kiroween-2026': 'description kiro_writeup',
  'lido-lego-grants': 'authors purpose',
  'meta-vr-start-competition-2026': 'description update_summary hand_interactions',
  'monad-metropolis': 'write_up',
  'nlnet-open-call': 'comparison challenges ecosystem codebase_ai_clarification',
  'otf-internet-freedom-fund': 'problem activities similar_projects beneficiaries why_you',
  'paypal-ai-hackathon': 'description tools update_explanation',
  'qnx-global-hackathon-2026': 'description build_instructions',
  'solana-foundation-grants': 'dev_tooling_instructions pitch competition public_good why_you',
  'solana-incubator-cohort-6': 'founders web3_experience blockchain_selection problem why_idea founder_market_fit uses_solana competition path_to_10m go_to_market magic_wand noteworthy_fact',
  'sovereign-tech-fund': 'in_depth dependencies target_groups scenario challenges alternatives plan',
  'spc-founder-fellowship-spring-2027': 'proudest artifacts',
  'uniswap-foundation-open-grants': 'what_and_who uniswap_contribution use_and_milestones team',
  'uniswap-foundation-security-fund': 'what_and_why competitors distribution custom_accounting hook_features tech_explained uniswap_benefit other_protocols milestones previous_work why_deserve',
  'z-fellows': 'project problem expertise competitors past_work',
};

test('v3.9.2 B1: the catalog fields that move from the builder to the agent for a linked record are exactly the signed-off set', async () => {
  const dir = join(import.meta.dirname, '../../../../programs');
  const moved: Record<string, string> = {};
  for (const slug of readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort()) {
    let r: ProgramRow;
    try {
      r = fromFile(slug);
    } catch {
      continue; // not a program file
    }
    const off = await withFlags('', () => prefill(r, facts, rec).fields);
    const on = await withFlags('apply_ready,draft_check', () => prefill(r, facts, rec).fields);
    const keys = on.filter((f, i) => f.from !== off[i].from).map((f) => {
      assert.deepEqual([off.find((x) => x.key === f.key)!.from, f.from], ['builder', 'agent'], `${slug}.${f.key}`);
      return f.key;
    });
    if (keys.length > 0) moved[slug] = keys.join(' ');
  }
  assert.deepEqual(moved, AGENT_DRAFTED);
});

test('v3.9.2 NB8: apply_ready without draft_check keeps the old routing: nothing checks the drafted text', () =>
  withFlags('apply_ready', () => {
    const futo = fromFile('futo-microgrants');
    assert.equal(prefill(futo, facts, rec).fields[0].from, 'builder');
    assert.ok(missingFor([futo], parseRecord({ person: { name: 'J', email: 'j@earnkit.com' }, projects: owner.projects }), false, true).some((m) => m.includes('on the solution')));
  }));

// Item 3: the personal website.

test('v3.9.2 item 3: person.website saves an https link, refuses anything else, and is in the record tool and /me', () => {
  const merge = (patch: unknown) => mergeRecord(EMPTY_RECORD, patch, 'agent', NOW);
  const ok = merge({ person: { website: 'https://jenil.com' } });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.record.person.website, 'https://jenil.com');
  assert.equal(parseRecord(JSON.parse(JSON.stringify(ok.record))).person.website, 'https://jenil.com');
  for (const bad of ['http://jenil.com', 'jenil.com', 'https://user:pw@jenil.com']) {
    const r = merge({ person: { website: bad, name: 'Jenil' } });
    assert.equal(r.record.person.website, undefined, bad);
    assert.equal(r.record.person.name, 'Jenil', bad);
    assert.ok(r.problems.some((p) => p.startsWith('person.website')), `${bad}: ${r.problems.join(' | ')}`);
  }
  assert.equal(RecordAdvertised.parse({ set: { person: { website: 'https://jenil.com' } } }).set?.person?.website, 'https://jenil.com');
  assert.equal(ME_LABELS['person.website' as keyof typeof ME_LABELS], 'Website');
});

test('v3.9.2 item 3: a record link is proof in a draft: the website, the repo, a GitHub profile of the project; any other link still fails', () => {
  const futo = fromFile('futo-microgrants').file;
  const text = (link: string) => `Hi FUTO team, I build EarnKit (https://github.com/earnkitai/earnkit), live at https://earnkit.com. Code at https://github.com/earnkitai. ${link}`;
  assert.deepEqual(checkDraft(futo, { application_email: text('Jenil Thakker https://jenil.com') }, owner, { now: NOW }).problems, []);
  assert.deepEqual(checkDraft(futo, { application_email: text('https://jenil.com/') }, owner, { now: NOW }).problems, []);
  const other = checkDraft(futo, { application_email: text('https://jenil.dev') }, owner, { now: NOW });
  assert.deepEqual(other.problems.map((p) => `${p.kind}:${p.detail}`), ['unsupported_link:https://jenil.dev']);
  const noSite = checkDraft(futo, { application_email: text('https://jenil.com') }, parseRecord({ ...owner, person: { name: 'Jenil Thakker' } }), { now: NOW });
  assert.deepEqual(noSite.problems.map((p) => `${p.kind}:${p.detail}`), ['unsupported_link:https://jenil.com']);
});

test('v3.9.2 NB5: a GitHub profile counts only for a team github, the signed-in login, or a record repo\'s owner', () => {
  const rec5 = parseRecord({ ...owner, person: { ...owner.person, x: 'jenilx', telegram: 'jeniltg' }, team: [{ name: 'Ada', github: 'ada-dev' }] });
  const own = ownHandles(rec5, 'jenil04');
  for (const h of ['earnkitai', 'ada-dev', 'jenil04']) assert.equal(ownLink(`https://github.com/${h}`, own), true, h);
  // An X or Telegram handle, or a name guess, is no GitHub account of theirs.
  for (const h of ['jenilx', 'jeniltg', 'earnkit', 'getearnkit', 'earnkithq']) assert.equal(ownLink(`https://github.com/${h}`, own), false, h);
  assert.equal(ownLink('https://github.com/jenil04', ownHandles(rec5)), false, 'no login given');
  // X profiles read as before.
  assert.equal(ownLink('https://x.com/jenilx', own), true);
  assert.equal(ownLink('https://x.com/getearnkit', own), true);
});

test('v3.9.2 item 3: record set and get carry the website, track check passes a draft with it, and deleting the record deletes it', () =>
  withFlags('draft_check', async () => {
    const b = await upsertBuilder({ github_id: 690_000 + Math.floor(Math.random() * 9_000), login: 'websitey', name: null, avatar_url: null }, NOW);
    await saveRecord(b.id, parseRecord({ projects: owner.projects }), NOW);
    const [i] = await sql()`INSERT INTO installations (token_hash, builder_id) VALUES (${'af-' + Math.random()}, ${b.id}) RETURNING id`;
    const c = { installationId: i.id as number, builderId: b.id, now: NOW };
    const set = await mcpCall(c, 'record', { set: { person: { name: 'Jenil Thakker', website: 'https://jenil.com' } } });
    assert.equal(set.isError, false, set.text);
    const got = await mcpCall(c, 'record', { get: true });
    assert.equal((got.reply as { summary: { facts: BuilderRecord } }).summary.facts.person.website, 'https://jenil.com');

    const id = `af-${Math.random().toString(36).slice(2, 8)}`;
    await upsertProgram(programFixture({ id, title: 'Orbit Builder Grants', organizer: 'Orbit Labs', submission_requirements: [
      { key: 'pitch', label: 'Pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a pitch' },
    ] as never }), 'file', NOW);
    const pass = await track(c, { action: 'check', program_id: id, project_id: 'earnkit', fields: { pitch: 'EarnKit for Orbit Builder Grants, by Jenil Thakker: https://jenil.com' } });
    assert.equal(pass.check?.pass, true, pass.agent_note);
    const fail = await track(c, { action: 'check', program_id: id, project_id: 'earnkit', fields: { pitch: 'EarnKit for Orbit Builder Grants: https://jenil.dev' } });
    assert.equal(fail.check?.pass, false);

    await deleteBuilder(b.id, NOW);
    assert.equal((await getRecord(b.id)).person.website, undefined);
    assert.equal((await sql()`SELECT count(*)::int AS n FROM builders WHERE id = ${b.id} AND record::text LIKE '%jenil.com%'`)[0].n, 0);
  }));

// Item 5: Base Ecosystem Fund for a chainless EarnKit.

test('v3.9.2 item 5: Base Ecosystem Fund is not a fit for EarnKit with no chains: it needs Base, and it is a long shot', () => {
  const v = evaluate(fromFile('base-ecosystem-fund'), facts, new Set(), NOW);
  assert.equal(v.status, 'no');
  assert.equal(v.reason, 'needs a contract on Base');
  assert.equal(v.long_shot, 'many apply, few are taken');
});

// Item 6: who sends an email program.

test('v3.9.2 item 6: an email program the builder "sends" is the agent\'s to send when the record says the agent may submit (apply_ready, NB1)', () =>
  withFlags('apply_ready', () => {
    const futo = fromFile('futo-microgrants');
    assert.equal(byEmail(futo.file), true);
    assert.equal(byEmail(fromFile('thiel-fellowship').file), false);
    assert.equal(builderPresses(futo.file, { agent_may_submit: true }), false);
    assert.equal(builderPresses(futo.file, { agent_may_submit: false }), true);
    assert.equal(builderPresses(futo.file, null), true, 'unlinked: no policy set, the program\'s word');
    // A form the program says only the builder submits stays theirs.
    assert.equal(builderPresses(fromFile('thiel-fellowship').file, { agent_may_submit: true }), true);
    assert.equal(blockersOf([futo], owner)[0]?.needs_click ?? false, false);
    assert.equal(blockersOf([futo], EMPTY_RECORD, false)[0].needs_click, true);
    assert.equal(blockersOf([futo], parseRecord({ policy: { agent_may_submit: false } }))[0].needs_click, true);
    // Review B2: under standing approval it is no click, but outside the approval.
    assert.deepEqual(blockersOf([futo], parseRecord({ ...owner, policy: { auto_apply: true } }))[0], { program_id: futo.id, sign_in: null, needs_click: false, needs: [], outside_approval: true });
  }));

test('v3.9.2 NB1: flag off, an email program stays the builder\'s to send (production behaviour)', () =>
  withFlags('', () => {
    const futo = fromFile('futo-microgrants');
    assert.equal(builderPresses(futo.file, { agent_may_submit: true }), true);
    assert.equal(blockersOf([futo], owner)[0].needs_click, true);
  }));

test('v3.9.2 item 6, NB2: track started on an email program says the agent drafts, checks and emails it, unless the record says the agent may not submit', () =>
  withFlags('apply_ready', async () => {
    const start = async (policy: Record<string, unknown>) => {
      const b = await upsertBuilder({ github_id: 699_000 + Math.floor(Math.random() * 900), login: 'mailer', name: null, avatar_url: null }, NOW);
      await saveRecord(b.id, parseRecord({ projects: [{ id: 'p1', name: 'Pip', live_url: 'https://pip.example' }], policy }), NOW);
      const [i] = await sql()`INSERT INTO installations (token_hash, builder_id) VALUES (${'af6-' + Math.random()}, ${b.id}) RETURNING id`;
      const id = `af6-${Math.random().toString(36).slice(2, 8)}`;
      const futo = fromFile('futo-microgrants').file;
      // Its rule (open source, small or early) is taken as confirmed here: this pins the send wording only.
      await upsertProgram({ ...futo, id, eligibility: [] }, 'file', NOW);
      return (await track({ installationId: i.id as number, builderId: b.id, now: NOW }, { program_id: id, status: 'started', project_id: 'p1' })).agent_note;
    };
    const yes = await start({ agent_may_submit: true });
    assert.ok(!yes.includes(BUILDER_SUBMITS), yes);
    assert.ok(yes.includes(AGENT_EMAILS), yes);
    assert.doesNotMatch(yes, /Fill the form/);
    const no = await start({ agent_may_submit: false });
    assert.ok(no.includes(BUILDER_SUBMITS), no);
  }));

// Review NB9: under standing approval, a send whose only unfilled answers were prose counts as approved only through a
// passing check of the sent text.

test('v3.9.2 NB9: standing approval covers a prose-only agent send only with a passing draft check', async () => {
  const send = async (flags: string) =>
    withFlags(flags, async () => {
      const b = await upsertBuilder({ github_id: 698_000 + Math.floor(Math.random() * 900), login: 'standing', name: null, avatar_url: null }, NOW);
      await saveRecord(b.id, parseRecord({ person: { name: 'Pat Lee', email: 'pat@pip.example' }, projects: [{ id: 'p1', name: 'Pip', live_url: 'https://pip.example' }], policy: { auto_apply: true, max_per_night: 5 } }), NOW);
      const [i] = await sql()`INSERT INTO installations (token_hash, builder_id) VALUES (${'af9-' + Math.random()}, ${b.id}) RETURNING id`;
      const c = { installationId: i.id as number, builderId: b.id, now: NOW };
      const id = `af9-${Math.random().toString(36).slice(2, 8)}`;
      await upsertProgram(programFixture({ id, title: 'Orbit Builder Grants', category: 'grant', submission_requirements: [
        { key: 'project_name', label: 'Project name', type: 'text', required: true, from: 'project', kind: 'name', todo: 'a project name' },
        { key: 'problem', label: 'What problem are you solving?', type: 'text', required: true, from: 'project', kind: 'problem', todo: 'the problem' },
      ] as never }), 'file', NOW);
      await track(c, { program_id: id, status: 'started', project_id: 'p1' });
      const good = { project_name: 'Pip', problem: 'Small teams lose track of their shared notes; Pip for Orbit Builder Grants fixes that.' };
      const sent = (final: Record<string, string>) => track(c, { program_id: id, status: 'applied', submitted_by: 'agent', project_id: 'p1', fields_used: ['project_name', 'problem'], final });
      const auto = async () => (await sql()`SELECT status, auto_applied FROM applications WHERE owner = ${`b:${b.id}`} AND program_id = ${id}`)[0];
      return { c, id, good, sent, auto };
    });
  const on = await withFlags('apply_ready,draft_check', async () => {
    const t = await send('apply_ready,draft_check');
    // No check: refused, nothing recorded.
    assert.equal((await t.sent(t.good)).refused, true);
    assert.equal((await t.auto()).status, 'started');
    const bad = await track(t.c, { action: 'check', program_id: t.id, project_id: 'p1', fields: { ...t.good, problem: `${t.good.problem} https://elsewhere.example` } });
    assert.equal(bad.check?.pass, false);
    assert.equal((await t.sent({ ...t.good, problem: `${t.good.problem} https://elsewhere.example` })).refused, true);
    const ok = await track(t.c, { action: 'check', program_id: t.id, project_id: 'p1', fields: t.good });
    assert.equal(ok.check?.pass, true, ok.agent_note);
    const r = await t.sent(t.good);
    assert.equal(r.refused, undefined, r.agent_note);
    return t.auto();
  });
  assert.deepEqual({ ...on }, { status: 'applied', auto_applied: true });
  // apply_ready off: the prose answer is the builder's, so the same checked send is outside the approval.
  const off = await withFlags('draft_check', async () => {
    const t = await send('draft_check');
    assert.equal((await track(t.c, { action: 'check', program_id: t.id, project_id: 'p1', fields: t.good })).check?.pass, true);
    await t.sent(t.good);
    return t.auto();
  });
  assert.deepEqual({ ...off }, { status: 'applied', auto_applied: false });
});
