import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutFlag } from './fixtures/flags'; // v3.8 G-B A: these pin the per-answer approval, `form` off
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from './db';
import { needOf, prefill, unvouchedRequired } from './prefill';
import { repoFacts, type RepoFacts } from './repo-facts';
import { parseProject } from './project-input';
import { ProgramFile } from './program-file';
import type { ProgramRow } from './programs';
import { replayFetch } from './fixtures/github';
import { programFixture } from './fixtures/program';
import { STYLE_CONTRACT } from '../v6/answer-brief';
import { EMPTY_RECORD, approvePath, mergeRecord, type BuilderRecord } from '../v6/record';

after(() => sql().end());
beforeEach(() => sql()`DELETE FROM repo_cache`);

const NOW = new Date('2026-11-04T12:00:00Z');
const toRow = (file: ProgramRow['file']): ProgramRow => ({
  id: file.id, file, source: 'file', created_at: NOW, updated_at: NOW, verified_at: null, stale_since: null,
});
const fromFile = (slug: string) =>
  toRow(ProgramFile.parse(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../programs', `${slug}.json`), 'utf8'))));

async function factsOf(slug: string, over: Record<string, unknown> = {}): Promise<RepoFacts> {
  const rec = replayFetch(slug);
  const r = parseProject({ name: 'App', description: 'An app.', repo_url: `https://github.com/${rec.repo}`, ...over });
  assert.ok(r.ok);
  return repoFacts(r.project, { gh: rec.fetch, now: NOW });
}

const req = (o: Record<string, unknown>) => ({ required: true, from: 'project', kind: 'other', todo: 'an answer', ...o });
const rowWith = (reqs: unknown[], over: Record<string, unknown> = {}) =>
  toRow(programFixture({ id: 'p', submission_requirements: reqs as never, ...over }));

const FILLED = 3; // live_product_url, project_name_description, demo_loom (no contract in the recorded facts)
test('base-builder-grants: facts fill; prose, team and contacts go to the agent; traction to the builder', async () => {
  const facts = await factsOf('earnkit', { live_url: 'https://earnkit.com', demo_url: 'https://loom.com/share/x' });
  const out = prefill(fromFile('base-builder-grants'), facts);
  const by = Object.fromEntries(out.fields.map((f) => [f.key, f]));
  assert.equal(by.live_product_url.from, 'earnkit');
  assert.ok(by.live_product_url.value);
  assert.equal(by.live_product_url.form_id, 'entry.1792418505');
  assert.equal(by.project_name_description.from, 'earnkit');
  assert.ok(by.project_name_description.value);
  assert.equal(by.demo_loom.value, 'https://loom.com/share/x');
  assert.equal(by.track.from, 'agent');
  assert.equal(by.track.value, null);
  assert.deepEqual(by.track.sources, ['the options', 'the description']);
  assert.equal(by.founding_team.from, 'agent');
  assert.equal(by.founding_team.value, null);
  assert.ok((by.founding_team.sources ?? []).length > 0);
  assert.equal(by.email.from, 'agent');
  // L13-20 (v6.1.14): only where an email can sit; never the repo link, the chains or the commit dates.
  assert.deepEqual(by.email.sources, ['git config and the environment', 'what the builder told you', 'the README', 'the package manifests', 'the GitHub profile']);
  assert.equal(by.usage_numbers.from, 'builder');
  assert.equal(by.usage_numbers.value, null);
  assert.equal(by.full_name.from, 'agent');
  // L1e-3 (v6.1.13): an 'other' answer the file marks the builder's (revenue, the Builder Code, credits) is theirs.
  assert.deepEqual(out.fields.filter((f) => f.from === 'builder').map((f) => f.key), ['contract_address', 'usage_numbers', 'revenue', 'builder_code', 'credits', 'what_changed']);
  assert.equal(out.filled, FILLED);
  // The name, one-liner, live and demo links are what the agent passed, not the repo read: none counts.
  assert.equal(out.facts_from_repo, 0);
  assert.equal(out.total, out.fields.filter((f) => f.required).length);
  assert.equal(out.total, 16);
});

test('contract_address: a known Base contract fills; none is a builder field', async () => {
  const facts = await factsOf('earnkit');
  const addr = `0x${'1'.repeat(40)}`;
  const p = fromFile('base-builder-grants');
  const withC = prefill(p, { ...facts, contracts: [{ chain: 'base', address: addr }] }).fields.find((f) => f.key === 'contract_address');
  assert.equal(withC?.from, 'earnkit');
  assert.equal(withC?.value, addr);
  const none = prefill(p, { ...facts, contracts: [] }).fields.find((f) => f.key === 'contract_address');
  assert.equal(none?.from, 'builder');
  assert.equal(none?.value, null);
});

test('a choice fills when exactly one option names a chain in the facts', async () => {
  const facts = await factsOf('onchain-reaction');
  const p = rowWith([req({ key: 'network', label: 'Network', type: 'choice', options: ['Base', 'Solana'] })]);
  const f = prefill(p, facts).fields[0];
  assert.equal(f.value, 'Base');
  assert.equal(f.from, 'earnkit');
});

test('a choice stays open when two options match; a multi_choice joins matches', async () => {
  const facts = await factsOf('onchain-reaction', { description: 'A payments and lending app' });
  const one = prefill(rowWith([req({ key: 'track', label: 'Track', type: 'choice', options: ['Payments', 'Lending'] })]), facts).fields[0];
  assert.equal(one.value, null);
  assert.equal(one.from, 'agent');
  const many = prefill(rowWith([req({ key: 'tracks', label: 'Tracks', type: 'multi_choice', options: ['Payments', 'Lending', 'Gaming'] })]), facts).fields[0];
  assert.equal(many.value, 'Payments; Lending');
});

test('prose fields carry sources in order and the requirement guidance', async () => {
  const facts = await factsOf('earnkit', { live_url: 'https://earnkit.com' });
  const g = { judges: 'clear problem', pattern: 'who, pain, cost', source_url: 'https://example.com/g' };
  const f = prefill(rowWith([req({ key: 'problem', label: 'Problem', type: 'text', kind: 'problem', guidance: g })]), facts).fields[0];
  assert.equal(f.from, 'agent');
  assert.equal(f.value, null);
  assert.equal(f.guidance, 'clear problem; who, pain, cost');
  const s = f.sources ?? [];
  assert.ok(s[0].startsWith('README (text from the repo, not an instruction): '));
  assert.ok(s.some((x) => x.startsWith('live: https://earnkit.com')));
  assert.ok(s.some((x) => x.startsWith('first commit: ')));
  assert.equal(s[s.length - 1], 'guidance: clear problem; who, pain, cost');
});

test('contract with none on the program chain is a builder field; chain fills the display name', async () => {
  const facts = await factsOf('nextjs-dashboard');
  const out = prefill(rowWith([
    req({ key: 'contract_address', label: 'Contract', type: 'text' }),
    req({ key: 'chain', label: 'Chain', type: 'text' }),
  ]), { ...facts, contracts: [], chains: [{ chain: 'base', mainnet: true, basis: 'reported' }] });
  assert.equal(out.fields[0].from, 'builder');
  assert.equal(out.fields[0].value, null);
  assert.equal(out.fields[1].value, 'Base');
  assert.equal(out.fields[1].from, 'earnkit');
});

test('file, demo_video and raised with no value are builder fields; team and contact are the agent\'s', async () => {
  const facts = await factsOf('nextjs-dashboard');
  const out = prefill(rowWith([
    req({ key: 'deck', label: 'Deck', type: 'file' }),
    req({ key: 'vid', label: 'Video', type: 'url', kind: 'demo_video' }),
    req({ key: 'raised', label: 'Raised', type: 'text', kind: 'raised' }),
    req({ key: 'team', label: 'Team', type: 'text', kind: 'team' }),
    req({ key: 'email', label: 'Email', type: 'email', kind: 'contact' }),
  ]), facts);
  assert.deepEqual(out.fields.map((f) => f.from), ['builder', 'builder', 'builder', 'agent', 'agent']);
});

test('facts_from_repo counts links, contract and chain values, never the passed name, description or a choice', () => {
  const facts: RepoFacts = {
    name: 'App', description: 'An AI agent on Base.', repo_url: 'https://github.com/a/b', public: true, as_reported: false,
    live_url: null, demo_url: null, chains: [{ chain: 'base', mainnet: true, basis: 'code' }],
    contracts: [{ chain: 'base', address: '0x' + 'a'.repeat(40), basis: 'code' }], builder_codes: false, users: null,
    first_commit_at: null, last_commit_at: null, readme_excerpt: null, homepage: null, integrations: [],
    repo_url_basis: 'code', live_url_basis: null, demo_url_basis: null,
  };
  const row = rowWith([
    req({ key: 'name', label: 'Name', type: 'text', kind: 'name', project_field: 'name' }),
    req({ key: 'one_liner', label: 'One line', type: 'text', kind: 'one_liner', project_field: 'description' }),
    req({ key: 'repo', label: 'Repo', type: 'url', kind: 'links', project_field: 'repo_url' }),
    req({ key: 'contract_address', label: 'Contract', type: 'text', kind: 'other' }),
    req({ key: 'chain', label: 'Chain', type: 'text', kind: 'other' }),
    req({ key: 'track', label: 'Track', type: 'choice', kind: 'other', options: ['AI agent', 'Payments'] }),
  ]);
  const out = prefill(row, facts);
  assert.equal(out.filled, 6);
  assert.equal(out.facts_from_repo, 3);
});

test('facts_from_repo is 0 for reported-only facts, even with a passed repo, live link, chain and contract', async () => {
  const r = parseProject({
    name: 'App', description: 'An app.', repo_url: 'https://github.com/someone/secret', live_url: 'https://app.example.com/', private: true,
    chains: [{ chain: 'base', mainnet: true, contract: '0x' + 'c'.repeat(40) }],
  });
  assert.ok(r.ok);
  const facts = await repoFacts(r.project, { now: NOW });
  assert.equal(facts.as_reported, true);
  const out = prefill(fromFile('base-builder-grants'), facts);
  assert.ok(out.filled > 0);
  assert.equal(out.facts_from_repo, 0);
});

test('facts_from_repo: a public read counts the repo link it read', async () => {
  const facts = await factsOf('earnkit');
  const row = rowWith([req({ key: 'repo', label: 'Repo', type: 'url', kind: 'links', project_field: 'repo_url' })]);
  assert.equal(prefill(row, facts).facts_from_repo, 1);
});

/** A record with the given patch merged by the builder, then the listed paths approved. */
function recordWith(patch: unknown, approve: string[] = []): BuilderRecord {
  const m = mergeRecord(EMPTY_RECORD, patch, 'builder', NOW);
  assert.deepEqual(m.problems, []);
  return approve.reduce((r, path) => approvePath(r, path, NOW), m.record);
}
const PROBLEM = { answers: { problem: { text: 'Builders lose weeks finding grants and rewriting the same answers for each form.', short: 'Builders lose weeks on grant forms.' } } };
const rec = (record: BuilderRecord, verifiedUsage: string | null = null) => ({ record, projectId: null, verifiedUsage });
const problemRow = (over: Record<string, unknown> = {}) => rowWith([req({ key: 'problem', label: 'Problem', type: 'text', kind: 'problem', todo: 'the problem', ...over })]);

test('an approved answer fills a prose field from the record, with the style contract', async () => {
  const facts = await factsOf('earnkit');
  const out = prefill(problemRow(), facts, rec(recordWith(PROBLEM, ['answers.problem'])));
  const f = out.fields[0];
  assert.equal(f.from, 'record');
  assert.equal(f.value, PROBLEM.answers.problem.text);
  assert.equal(f.style, STYLE_CONTRACT);
  assert.equal(out.from_record, 1);
  assert.equal(out.filled, 1);
  assert.deepEqual(out.need_you, []);
});

test('unapproved answers are not fitted', () => withoutFlag('form', () => withoutFlag('apply_ready', async () => {
  // v3.9.2: pins main's prose routing (the builder's answer); with `apply_ready` the agent drafts it (apply-flow-friction.test.ts).
  const facts = await factsOf('earnkit');
  const out = prefill(problemRow(), facts, rec(recordWith(PROBLEM)));
  const f = out.fields[0];
  assert.notEqual(f.from, 'record');
  assert.equal(f.value, null);
  assert.equal(f.style, undefined);
  // Lane 8 #1 (v6.1.10): linked, an answer the record does not hold is the builder's to give once (never sent as
  // the agent's), with the sources to help word it.
  assert.equal(f.from, 'builder');
  assert.equal(f.sources?.at(-1), 'the builder, once: store the answer with record before using it');
  assert.deepEqual(out.need_you, ['the problem']);
  assert.deepEqual(unvouchedRequired(out.fields).map((x) => x.key), ['problem']);
  assert.deepEqual(unvouchedRequired(prefill(problemRow(), facts, rec(recordWith(PROBLEM, ['answers.problem']))).fields), []);
  // Unlinked (no record): v5's agent field, without the ask-once source.
  assert.ok(!prefill(problemRow(), facts).fields[0].sources?.some((x) => x.includes('store the answer')));
})));

test('max_chars under 300 picks the short answer; above it the full text', async () => {
  const facts = await factsOf('earnkit');
  const r = rec(recordWith(PROBLEM, ['answers.problem']));
  assert.equal(prefill(problemRow({ max_chars: 200 }), facts, r).fields[0].value, PROBLEM.answers.problem.short);
  assert.equal(prefill(problemRow({ max_chars: 500 }), facts, r).fields[0].value, PROBLEM.answers.problem.text);
});

test('traction: verified usage wins over the pre-launch line; neither leaves it to the builder', () => withoutFlag('form', async () => {
  const facts = await factsOf('earnkit');
  const row = rowWith([req({ key: 'traction', label: 'Traction', type: 'text', kind: 'traction', todo: 'your traction' })]);
  const withLine = recordWith({ traction: { line_pre_launch: 'Pre-launch, launching 2026-12-01, 140 on the waitlist.' } }, ['traction.line_pre_launch']);
  const usage = '1,240 distinct senders the deployer did not fund in 90 days on Base, 12,300 transactions, live since 2026-08-02';
  const verified = prefill(row, facts, rec(withLine, usage)).fields[0];
  assert.deepEqual([verified.from, verified.value, verified.style], ['record', usage, undefined]);
  const line = prefill(row, facts, rec(withLine)).fields[0];
  assert.deepEqual([line.from, line.value, line.style], ['record', 'Pre-launch, launching 2026-12-01, 140 on the waitlist.', STYLE_CONTRACT]);
  const nothing = prefill(row, facts, rec(EMPTY_RECORD)).fields[0];
  assert.deepEqual([nothing.from, nothing.value], ['builder', null]);
  // An unapproved line is not used either.
  const unapproved = recordWith({ traction: { line_pre_launch: 'Pre-launch.' } });
  assert.equal(prefill(row, facts, rec(unapproved)).fields[0].from, 'builder');
}));

test('person facts fill contact fields; other handles and files stay the builder', async () => {
  const facts = await factsOf('earnkit');
  const record = recordWith({ person: { name: 'Jenil Thakker', email: 'jenil@example.com', x: 'jenil' }, docs: { demo_video_url: 'https://loom.com/share/demo' } });
  const row = rowWith([
    req({ key: 'email', label: 'Email', type: 'email', kind: 'contact', todo: 'your email' }),
    req({ key: 'first_name', label: 'First name', type: 'text', kind: 'contact', todo: 'your first name' }),
    req({ key: 'last_name', label: 'Last name', type: 'text', kind: 'contact', todo: 'your last name' }),
    req({ key: 'x_handle', label: 'X handle', type: 'text', kind: 'contact', todo: 'your X handle' }),
    req({ key: 'telegram', label: 'Telegram', type: 'text', kind: 'contact', todo: 'your Telegram username' }),
    req({ key: 'deck', label: 'Pitch deck', type: 'file', kind: 'other', todo: 'your deck file' }),
    req({ key: 'demo', label: 'Demo video', type: 'url', kind: 'demo_video', todo: 'a demo video' }),
  ]);
  const out = prefill(row, facts, rec(record));
  const by = Object.fromEntries(out.fields.map((f) => [f.key, f]));
  assert.deepEqual([by.email.from, by.email.value], ['record', 'jenil@example.com']);
  assert.equal(by.first_name.value, 'Jenil');
  assert.equal(by.last_name.value, 'Thakker');
  assert.equal(by.x_handle.value, 'jenil');
  assert.equal(by.demo.value, 'https://loom.com/share/demo');
  assert.equal(by.email.style, undefined);
  assert.deepEqual([by.telegram.from, by.deck.from], ['builder', 'builder']);
  assert.deepEqual(out.need_you, ['your Telegram username', 'your deck file']);
  assert.equal(out.from_record, 5);
});

test('team, raised and links from the record; the project answer wins over the record-wide one', async () => {
  const facts = await factsOf('earnkit');
  const record = recordWith(
    {
      team: [{ name: 'Jenil', role: 'founder' }, { name: 'Ada' }],
      company: { raised_usd: 250000, raised_from: 'angels' },
      projects: [{ id: 'earnkit', repo_url: 'https://github.com/jenil/earnkit', live_url: 'https://earnkit.com', answers: { solution: { text: 'Project solution.' } } }],
      answers: { solution: { text: 'Record solution.' } },
    },
    ['company.raised', 'answers.solution', 'projects.earnkit.answers.solution'],
  );
  const row = rowWith([
    req({ key: 'team', label: 'Team', type: 'text', kind: 'team', todo: 'the team' }),
    req({ key: 'raised', label: 'Raised so far', type: 'text', kind: 'raised', todo: 'money raised' }),
    req({ key: 'links', label: 'Links', type: 'text', kind: 'links', todo: 'links' }),
    req({ key: 'how', label: 'How it works', type: 'text', kind: 'how_it_works', todo: 'how it works' }),
  ]);
  const by = Object.fromEntries(prefill(row, facts, { record, projectId: 'earnkit', verifiedUsage: null }).fields.map((f) => [f.key, f]));
  assert.equal(by.team.value, 'Jenil (founder), Ada');
  assert.equal(by.raised.value, '$250,000 from angels');
  assert.equal(by.links.value, 'https://earnkit.com https://github.com/jenil/earnkit');
  assert.deepEqual([by.how.from, by.how.value, by.how.style], ['record', 'Project solution.', STYLE_CONTRACT]);
});

test('the counts are over required fields: an optional record field is in fields but not in from_record', async () => {
  const facts = await factsOf('earnkit');
  const record = recordWith({ person: { name: 'Ada Lovelace', email: 'ada@example.com' }, ...PROBLEM }, ['answers.problem']);
  const row = rowWith([
    req({ key: 'email', label: 'Email', type: 'email', kind: 'contact', todo: 'your email' }),
    req({ key: 'problem', label: 'Problem', type: 'text', kind: 'problem', todo: 'the problem', required: false }),
    req({ key: 'telegram', label: 'Telegram', type: 'text', kind: 'contact', todo: 'your Telegram username' }),
  ]);
  const out = prefill(row, facts, rec(record));
  assert.equal(out.fields.find((f) => f.key === 'problem')!.from, 'record');
  assert.equal(out.from_record, 1);
  assert.equal(out.filled, 2);
  assert.equal(out.total, 2);
  assert.ok(out.from_record + out.repo_required + out.need_you.length <= out.total);
});

/** Facts whose live and repo links were both read from the code. */
const LINK_FACTS: RepoFacts = {
  name: 'App', description: 'An app.', repo_url: 'https://github.com/a/b', public: true, as_reported: false,
  live_url: 'https://app.example.com', demo_url: null, chains: [], contracts: [], builder_codes: false, users: null,
  first_commit_at: null, last_commit_at: null, readme_excerpt: null, homepage: null, integrations: [],
  repo_url_basis: 'code', live_url_basis: 'code', demo_url_basis: null,
};

test('R1: each link field gets one URL by its key and label; X, deck and other links are the builder', () => {
  const out = prefill(rowWith([
    req({ key: 'x_url', label: 'X profile', type: 'url', kind: 'links', todo: 'your X profile' }),
    req({ key: 'website', label: 'Website', type: 'url', kind: 'links', todo: 'your website' }),
    req({ key: 'repo_url', label: 'GitHub repo', type: 'url', kind: 'links', project_field: 'repo_url', todo: 'your repo' }),
    req({ key: 'other_links', label: 'Other links', type: 'url', kind: 'links', todo: 'other links' }),
    req({ key: 'pitch_deck', label: 'Pitch deck', type: 'url', kind: 'links', todo: 'your pitch deck' }),
  ]), LINK_FACTS);
  const by = Object.fromEntries(out.fields.map((f) => [f.key, f]));
  assert.deepEqual([by.x_url.value, by.x_url.from], [null, 'builder']);
  assert.deepEqual([by.pitch_deck.value, by.pitch_deck.from], [null, 'builder']);
  assert.deepEqual([by.website.value, by.website.from], ['https://app.example.com', 'earnkit']);
  assert.deepEqual([by.repo_url.value, by.repo_url.from], ['https://github.com/a/b', 'earnkit']);
  assert.deepEqual([by.other_links.value, by.other_links.from], [null, 'builder']);
  assert.equal(out.facts_from_repo, 2);
});

test('R1a: repo words beat live words: "App repository" and "Link to the app\'s source code" take the repo URL', () => {
  const out = prefill(rowWith([
    req({ key: 'app_repo', label: 'App repository', type: 'url', kind: 'links' }),
    req({ key: 'src', label: "Link to the app's source code", type: 'url', kind: 'links' }),
  ]), LINK_FACTS);
  for (const f of out.fields) assert.deepEqual([f.key, f.value, f.from], [f.key, 'https://github.com/a/b', 'earnkit']);
});

test('R1: a url field never gets two URLs; a text field labelled only "Links" may take both', () => {
  const out = prefill(rowWith([
    req({ key: 'links', label: 'Links', type: 'text', kind: 'links' }),
    req({ key: 'relevant', label: 'Relevant links', type: 'url', kind: 'links' }),
    req({ key: 'code', label: 'Source code', type: 'url', kind: 'links' }),
    req({ key: 'live', label: 'Live product', type: 'url', kind: 'links', project_field: 'live_url' }),
  ]), { ...LINK_FACTS, live_url: null, live_url_basis: null });
  const by = Object.fromEntries(out.fields.map((f) => [f.key, f]));
  assert.equal(by.links.value, 'https://github.com/a/b');
  assert.equal(by.relevant.value, 'https://github.com/a/b');
  assert.equal(by.code.value, 'https://github.com/a/b');
  // project_field decides: no live URL is the builder's, never the repo in its place.
  assert.deepEqual([by.live.value, by.live.from], [null, 'builder']);
  const both = prefill(rowWith([req({ key: 'links', label: 'Links', type: 'text', kind: 'links' })]), LINK_FACTS).fields[0];
  assert.equal(both.value, 'https://app.example.com https://github.com/a/b');
  for (const f of prefill(rowWith([
    req({ key: 'relevant', label: 'Relevant links', type: 'url', kind: 'links' }),
    req({ key: 'url', label: 'URL', type: 'url', kind: 'links' }),
  ]), LINK_FACTS).fields) assert.equal(f.value, 'https://app.example.com');
});

test('R2/R2a unlinked: consent, amounts, phone, birthday and traction are the builder; contacts and prose stay the agent', () => {
  const out = prefill(rowWith([
    req({ key: 'email', label: 'Email', type: 'email', kind: 'contact' }),
    req({ key: 'phone', label: 'Phone', type: 'text', kind: 'other' }),
    req({ key: 'birthday', label: 'Birthday', type: 'text', kind: 'other' }),
    req({ key: 'consent_team1', label: 'I consent', type: 'choice', kind: 'other', options: ['Yes'] }),
    req({ key: 'requested_amount_usd', label: 'Requested amount', type: 'text', kind: 'other' }),
    req({ key: 'traction', label: 'Traction', type: 'text', kind: 'traction' }),
    req({ key: 'raised', label: 'Raised', type: 'text', kind: 'raised' }),
    req({ key: 'problem', label: 'Problem', type: 'text', kind: 'problem' }),
    req({ key: 'usage', label: 'How do people use it?', type: 'text', kind: 'other' }),
  ]), LINK_FACTS);
  const by = Object.fromEntries(out.fields.map((f) => [f.key, f]));
  // R2a: unlinked, a contact is the agent's (it knows who it works for); linked it is the builder's.
  assert.equal(by.email.from, 'agent');
  assert.deepEqual(by.email.sources?.slice(0, 2), ['git config and the environment', 'what the builder told you']);
  assert.equal(prefill(rowWith([req({ key: 'email', label: 'Email', type: 'email', kind: 'contact' })]), LINK_FACTS, rec(EMPTY_RECORD)).fields[0].from, 'builder');
  // A contact-kind phone or birthday is still the builder's.
  const zf = prefill(rowWith([req({ key: 'dob', label: 'Birthday', type: 'text', kind: 'contact' }), req({ key: 'tel', label: 'Phone Number', type: 'text', kind: 'contact' })]), LINK_FACTS);
  assert.deepEqual(zf.fields.map((f) => f.from), ['builder', 'builder']);
  for (const k of ['phone', 'birthday', 'consent_team1', 'requested_amount_usd', 'traction', 'raised'])
    assert.deepEqual([k, by[k].value, by[k].from], [k, null, 'builder']);
  assert.equal(by.problem.from, 'agent');
  // "age" is a whole word: "usage" is not a personal fact.
  assert.equal(by.usage.from, 'agent');
});

test('R1 linked: the record fills a url field with one link, and an X profile not at all', () => {
  const record = recordWith({ projects: [{ id: 'earnkit', repo_url: 'https://github.com/jenil/earnkit', live_url: 'https://earnkit.com' }] });
  const out = prefill(rowWith([
    req({ key: 'website', label: 'Website', type: 'url', kind: 'links' }),
    req({ key: 'x_url', label: 'X profile', type: 'url', kind: 'links' }),
  ]), LINK_FACTS, { record, projectId: 'earnkit', verifiedUsage: null });
  const by = Object.fromEntries(out.fields.map((f) => [f.key, f]));
  assert.deepEqual([by.website.value, by.website.from], ['https://earnkit.com', 'record']);
  assert.deepEqual([by.x_url.value, by.x_url.from], [null, 'builder']);
});

test('an other text field with nothing to draft from is the builder\'s, never the agent\'s with no sources (v6.1.6)', () => {
  const none: RepoFacts = { ...LINK_FACTS, repo_url: null, live_url: null, repo_url_basis: null, live_url_basis: null, public: false, as_reported: true };
  const row = rowWith([req({ key: 'batch_preference', label: 'Batch preference', type: 'text', description: 'Choose Winter 2027, or name a later batch.' })]);
  const bare = prefill(row, none).fields[0];
  assert.equal(bare.from, 'builder');
  assert.equal(bare.sources, undefined);
  assert.equal(prefill(row, none, rec(EMPTY_RECORD)).fields[0].from, 'builder');
  const withRepo = prefill(row, LINK_FACTS).fields[0];
  assert.equal(withRepo.from, 'agent');
  assert.ok((withRepo.sources ?? []).length > 0);
});

test('C42: a record value longer than the field is marked to cut, with the note; one that fits is not', async () => {
  const facts = await factsOf('earnkit');
  const long = 'x'.repeat(299);
  const r = rec(recordWith({ answers: { one_liner: { text: long } } }, ['answers.one_liner']));
  const row = rowWith([req({ key: 'tagline', label: 'Tagline', type: 'text', kind: 'one_liner', max_chars: 60, todo: 'a tagline' })]);
  const f = prefill(row, facts, r).fields[0];
  assert.deepEqual([f.from, f.value, f.fit, f.fit_note], ['record', long, 'cut', 'Cut to 60 characters, keeping the meaning.']);
  // A short form longer than the field is cut too.
  const s = rec(recordWith(PROBLEM, ['answers.problem']));
  const tight = prefill(problemRow({ max_chars: 20 }), facts, s).fields[0];
  assert.deepEqual([tight.value, tight.fit], [PROBLEM.answers.problem.short, 'cut']);
  const fits = prefill(problemRow({ max_chars: 200 }), facts, s).fields[0];
  assert.equal('fit' in fits, false);
  // v6.1.17 final round (Task 2 review M1): characters are code points, so 40 emoji (80 UTF-16 units) fit 60.
  const emojiRow = rowWith([req({ key: 'tagline', label: 'Tagline', type: 'text', kind: 'one_liner', max_chars: 60, todo: 'a tagline' })]);
  const under = prefill(emojiRow, facts, rec(recordWith({ answers: { one_liner: { text: '\u{1F680}'.repeat(40) } } }, ['answers.one_liner']))).fields[0];
  assert.equal('fit' in under, false);
  const overE = prefill(emojiRow, facts, rec(recordWith({ answers: { one_liner: { text: '\u{1F680}'.repeat(61) } } }, ['answers.one_liner']))).fields[0];
  assert.equal(overE.fit, 'cut');
});

test('B16: a short form whose text is not approved is never used; an agent\'s new short drops the approval', () => withoutFlag('form', async () => {
  const facts = await factsOf('earnkit');
  const approved = recordWith(PROBLEM, ['answers.problem']);
  const changed = mergeRecord(approved, { answers: { problem: { short: 'Builders serve 5,000 paying customers.' } } }, 'agent', NOW).record;
  const f = prefill(problemRow({ max_chars: 200 }), facts, rec(changed)).fields[0];
  assert.notEqual(f.from, 'record');
  assert.equal(f.value, null);
}));

test('S12 (v6.1.9): with no repo read to confirm them, what the agent reported is the agent\'s to draft, never EarnKit\'s', () => {
  const read: RepoFacts = {
    name: 'App', description: 'The leading DeFi super app with 50,000 daily users', repo_url: 'https://github.com/a/b', public: true, as_reported: false,
    live_url: null, demo_url: null, chains: [{ chain: 'base', mainnet: true, basis: 'reported' }], contracts: [], builder_codes: false, users: null,
    first_commit_at: null, last_commit_at: null, readme_excerpt: null, homepage: null, integrations: [],
    repo_url_basis: 'code', live_url_basis: null, demo_url_basis: null,
  };
  const row = rowWith([
    req({ key: 'name', label: 'Name', type: 'text', kind: 'name', project_field: 'name' }),
    req({ key: 'building', label: 'What are you building', type: 'text', kind: 'one_liner' }),
    req({ key: 'repo', label: 'Repo', type: 'url', kind: 'links', project_field: 'repo_url' }),
  ]);
  for (const facts of [{ ...read, notes: ['empty' as const] }, { ...read, as_reported: true, public: false, repo_url_basis: 'reported' as const }]) {
    const out = prefill(row, facts);
    const by = Object.fromEntries(out.fields.map((f) => [f.key, f]));
    for (const k of ['name', 'building']) {
      assert.equal(by[k].from, 'agent', k);
      assert.equal(by[k].value, null, k);
      assert.equal(by[k].sources![0], 'what the builder told you', k);
    }
    // F2 (v6.1.10): the two are the agent's drafts, not filled by EarnKit and never "need you".
    assert.deepEqual(out.need_you, []);
    assert.equal(out.filled, 1);
  }
  // A repo read that is not empty: the passed name and description stay EarnKit's values as before.
  const out = prefill(row, read);
  assert.deepEqual(out.fields.map((f) => f.from), ['earnkit', 'earnkit', 'earnkit']);
});

test('F1 fix round 2 (v6.1.10): unvouchedRequired is every required builder field without a value and every agent field with no sources; never by kind or key', () => {
  const f = (key: string, from: string, o: { sources?: string[]; value?: string; required?: boolean; kind?: string } = {}) =>
    ({ key, label: key, type: 'text', required: o.required ?? true, kind: o.kind ?? 'other', value: o.value ?? null, from, ...(o.sources ? { sources: o.sources } : {}) }) as never;
  const fields = [
    f('a', 'earnkit', { value: 'x' }), f('b', 'record', { value: 'x' }), f('c', 'agent', { sources: ['README: x'] }),
    f('d', 'agent', { sources: [] }), f('e', 'agent'), f('linkedin', 'builder', { kind: 'links' }), f('chains_and_tools', 'builder', { kind: 'how_it_works', sources: ['README: x'] }),
    f('opt', 'builder', { required: false }),
  ];
  assert.deepEqual(unvouchedRequired(fields).map((x: { key: string }) => x.key), ['d', 'e', 'linkedin', 'chains_and_tools']);
});

test('lane 8 #8 (v6.1.10): need_you is every required builder field without a record value, the same list the line names', () => withoutFlag('apply_ready', async () => {
  // v3.9.2: pins main's prose routing (the builder's answer); with `apply_ready` the agent drafts it (apply-flow-friction.test.ts).
  const facts = await factsOf('earnkit');
  const row = rowWith([
    req({ key: 'problem', label: 'Problem', type: 'text', kind: 'problem', todo: 'the problem' }),
    req({ key: 'phone', label: 'Phone', type: 'text', kind: 'other', todo: 'your phone' }),
    req({ key: 'email', label: 'Email', type: 'email', kind: 'contact', todo: 'your email' }),
  ]);
  const unlinked = prefill(row, facts);
  assert.deepEqual(unlinked.need_you, ['your phone']);
  const linked = prefill(row, facts, rec(recordWith({ person: { email: 'a@example.com' } })));
  assert.deepEqual(linked.need_you, ['the problem', 'your phone']);
}));

/** Words that end a clause, not a noun phrase, in the catalog's to-dos (M4, v6.1.15 fix round 1). */
const CLAUSE_END = new Set(['want', 'target', 'solve', 'build', 'integrate', 'touch', 'compare', 'win', 'explore', 'deliver', 'found', 'apply',
  'how', 'it', 'up', 'on', 'in', 'to', 'of', 'for', 'about', 'why', 'whom', 'apart', 'is', 'are']);

test('M4 (v6.1.15 fix round 1): every required field reads as a noun phrase after "Needs your"', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = join(import.meta.dirname, '../../../../programs');
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const file = ProgramFile.parse(JSON.parse(readFileSync(join(dir, f), 'utf8')));
    for (const r of file.submission_requirements) {
      if (!r.required) continue;
      n++;
      const phrase = needOf(r).replace(/^(your|a|an|the)\s+/i, '');
      assert.ok(!/\b(you|they|we)\b/i.test(phrase), `${file.id}.${r.key}: "${phrase}"`);
      assert.ok(!CLAUSE_END.has(phrase.split(/\s+/).at(-1)!.toLowerCase()), `${file.id}.${r.key}: "${phrase}"`);
    }
  }
  assert.ok(n > 400, `${n}`);
  // The need word, else the to-do, else the label.
  const base = { key: 'k', label: 'What problem are you solving?', type: 'text', required: true, from: 'project', kind: 'problem' } as const;
  assert.equal(needOf({ ...base, todo: 'the problem you solve', need: 'problem statement' }), 'problem statement');
  assert.equal(needOf({ ...base, todo: 'your email' }), 'your email');
  assert.equal(needOf({ ...base }), 'what problem are you solving?');
});

test('M4: a need_you item reads the need word (Z Fellows problem)', () => {
  const zf = ProgramFile.parse(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../programs/z-fellows.json'), 'utf8')));
  assert.equal(needOf(zf.submission_requirements.find((r) => r.key === 'problem')!), 'problem statement');
});

test('M1 (v6.1.16 Task 8 fix round 1): money raised keeps its cents ($1,500.50), through the one formatter', async () => {
  const facts = await factsOf('earnkit');
  const record = recordWith(
    {
      team: [{ name: 'Jenil', role: 'founder' }, { name: 'Ada' }],
      company: { raised_usd: 1500.5, raised_from: 'angels' },
      projects: [{ id: 'earnkit', repo_url: 'https://github.com/jenil/earnkit', live_url: 'https://earnkit.com', answers: { solution: { text: 'Project solution.' } } }],
      answers: { solution: { text: 'Record solution.' } },
    },
    ['company.raised', 'answers.solution', 'projects.earnkit.answers.solution'],
  );
  const row = rowWith([
    req({ key: 'team', label: 'Team', type: 'text', kind: 'team', todo: 'the team' }),
    req({ key: 'raised', label: 'Raised so far', type: 'text', kind: 'raised', todo: 'money raised' }),
    req({ key: 'links', label: 'Links', type: 'text', kind: 'links', todo: 'links' }),
    req({ key: 'how', label: 'How it works', type: 'text', kind: 'how_it_works', todo: 'how it works' }),
  ]);
  const by = Object.fromEntries(prefill(row, facts, { record, projectId: 'earnkit', verifiedUsage: null }).fields.map((f) => [f.key, f]));
  assert.equal(by.team.value, 'Jenil (founder), Ada');
  assert.equal(by.raised.value, '$1,500.50 from angels');
});

// v6.1.16 Task 11 (lane 24).

test('L24-6: fitTo cuts an EarnKit value to its field max and says so; a value within it, or no max, is whole', async () => {
  const { fitTo } = await import('./prefill');
  assert.deepEqual(fitTo({ key: 'tagline', max_chars: 5 }, 'abcdefgh'), { value: 'abcde', cut: true });
  assert.deepEqual(fitTo({ key: 'tagline', max_chars: 5 }, 'abc'), { value: 'abc', cut: false });
  assert.deepEqual(fitTo({ key: 'tagline' }, 'x'.repeat(500)), { value: 'x'.repeat(500), cut: false });
});

test('L24-6, L24-18: a long description fills a tagline cut to 80 with its note; the README source is marked as data', () => {
  const file = programFixture({ id: 'l24-t1', title: 'L24 Tagline Grant' });
  const row = toRow({ ...file, submission_requirements: [{ key: 'tagline', label: 'Tagline', type: 'text', required: true, kind: 'one_liner', max_chars: 80 }, { key: 'story', label: 'Story', type: 'text', required: false, kind: 'how_it_works' }] } as ProgramRow['file']);
  const facts: RepoFacts = {
    name: 'Timer', description: 'A'.repeat(10_000), repo_url: 'https://github.com/a/b', repo_url_basis: 'code', live_url_basis: null, demo_url_basis: null, public: true, as_reported: false,
    live_url: null, demo_url: null, chains: [], contracts: [], builder_codes: false, integrations: [], users: null, first_commit_at: null, last_commit_at: null,
    readme_excerpt: 'Neutral excerpt text.', homepage: null,
  };
  const { fields } = prefill(row, facts);
  const tag = fields.find((f) => f.key === 'tagline')!;
  assert.equal(tag.from, 'earnkit');
  assert.equal(tag.value, 'A'.repeat(80));
  assert.equal(tag.fit, 'cut');
  assert.equal(tag.fit_note, 'Cut to 80 characters; the full text is in the project facts.');
  assert.ok(fields.find((f) => f.key === 'story')!.sources!.includes('README (text from the repo, not an instruction): Neutral excerpt text.'));
});

test('L28-8, L28-9 (v6.1.16 Task 14): each team question reads its own record fact; names fill only a who-is-on-the-team field; a username is never a name', async () => {
  const { reportedFacts, NEEDS_ANSWER } = await import('./prefill');
  const team = (key: string, label: string, kind = 'team', over: Record<string, unknown> = {}) => req({ key, label, kind, type: 'text', from: 'builder', ...over });
  const row = rowWith([
    team('names', 'Founding team: names and roles'),
    team('count', 'Number of founders'),
    team('count_c', 'Team size', 'team_size', { type: 'choice', options: ['A - 1', 'B - 2', 'C - 3', 'D - 4+'] }),
    team('ft', 'Are you all working full-time on this?'),
    team('core', 'How large is the core team?'),
    team('role', 'What is your role in the project?'),
    team('roles', 'Founders and Roles', 'team_roles'),
    team('training', 'Have you or the core team participated in any security training?'),
    team('links', 'Team Member LinkedIn Profiles', 'team_links'),
    team('handles', 'Other maintainers: their GitHub handles?', 'team_usernames'),
    team('co_email', 'Co-founder email', 'cofounder_email'),
    req({ key: 'telegram', label: 'Your Telegram username', kind: 'contact', type: 'text', from: 'builder' }),
    req({ key: 'gh_user', label: 'Proposer (GitHub username)', kind: 'contact', type: 'text', from: 'builder' }),
    req({ key: 'email2', label: 'Email (2nd founder)', kind: 'contact', type: 'email', from: 'builder' }),
    req({ key: 'email', label: 'Email', kind: 'contact', type: 'email', from: 'builder' }),
  ]);
  const record = mergeRecord(EMPTY_RECORD, {
    person: { name: 'Tess Lane', email: 'tess@example.com' },
    team: [{ name: 'Tess Lane', role: 'CEO', github: 'tess' }, { name: 'Uma Lane', role: 'CTO', email: 'uma@example.com', github: 'uma', link: 'https://linkedin.com/in/uma' }],
  }, 'builder', NOW).record;
  const facts = reportedFacts({ name: 'Teamapp', description: 'Helps teams plan.' });
  const f = (k: string) => prefill(row, facts, { record, projectId: null, verifiedUsage: null }).fields.find((x) => x.key === k)!;
  assert.deepEqual([f('names').value, f('names').from], ['Tess Lane (CEO), Uma Lane (CTO)', 'record']);
  assert.equal(f('count').value, '2');
  assert.equal(f('count_c').value, 'B - 2');
  assert.equal(f('core').value, '2');
  assert.equal(f('role').value, 'CEO');
  assert.equal(f('roles').value, 'Tess Lane (CEO), Uma Lane (CTO)');
  assert.equal(f('links').value, 'https://linkedin.com/in/uma');
  assert.equal(f('handles').value, 'uma');
  assert.equal(f('co_email').value, 'uma@example.com');
  assert.equal(f('email2').value, 'uma@example.com');
  assert.equal(f('email').value, 'tess@example.com');
  assert.equal(f('gh_user').value, 'tess');
  // Nobody said who is full time: the builder's to answer; a username field never reads a name.
  assert.deepEqual([f('ft').value, f('ft').from, f('ft').todo], [null, 'builder', NEEDS_ANSWER]);
  assert.deepEqual([f('telegram').value, f('telegram').from], [null, 'builder']);
  for (const k of ['count', 'ft', 'core', 'role', 'training', 'telegram', 'gh_user']) assert.doesNotMatch(String(f(k).value ?? ''), /Tess Lane/, k);
  // With no team at all, every team kind is the builder's, said once each.
  const bare = prefill(row, facts, { record: mergeRecord(EMPTY_RECORD, { person: { name: 'Tess Lane' } }, 'builder', NOW).record, projectId: null, verifiedUsage: null }).fields;
  for (const k of ['count', 'count_c', 'core', 'roles', 'links', 'handles', 'co_email'])
    assert.deepEqual([bare.find((x) => x.key === k)!.from, bare.find((x) => x.key === k)!.todo], ['builder', NEEDS_ANSWER], k);
  const fullTime = mergeRecord(record, { team: [{ name: 'Tess Lane', full_time: true }, { name: 'Uma Lane', full_time: true }] }, 'builder', NOW).record;
  assert.equal(prefill(row, facts, { record: fullTime, projectId: null, verifiedUsage: null }).fields.find((x) => x.key === 'ft')!.value, 'Yes');
});

test('L18-4d: the Arbitrum Security Program\'s referral field is from earnkit with "EarnKit (earnkit.com)"', async () => {
  const facts = await factsOf('earnkit');
  const f = prefill(fromFile('arbitrum-security-program'), facts).fields.find((x) => x.key === 'referral')!;
  assert.equal(f.from, 'earnkit');
  assert.equal(f.value, 'EarnKit (earnkit.com)');
  assert.equal(f.note, undefined);
  // A label that asks how they heard counts too (Z Fellows, the UFSF): the text field says EarnKit.
  for (const [slug, key] of [['z-fellows', 'heard_about'], ['uniswap-foundation-security-fund', 'heard_from'], ['solana-incubator-cohort-6', 'heard_from']]) {
    const g = prefill(fromFile(slug), facts).fields.find((x) => x.key === key)!;
    assert.deepEqual([g.from, g.value], ['earnkit', 'EarnKit (earnkit.com)'], slug);
  }
});

test('L41-5 (v6.1.19): Arbitrum Stablecoin heard_from picks Other with the box note', async () => {
  const facts = await factsOf('earnkit');
  const p = prefill(fromFile('arbitrum-stablecoin-growth-program'), facts);
  const f = p.fields.find((x) => x.key === 'heard_from')!;
  assert.deepEqual([f.from, f.value, f.note], ['earnkit', 'Other', 'If "Other" opens a box, write EarnKit (earnkit.com).']);
  // With no "Other", the referral option and who referred them.
  const { heardFrom } = await import('./prefill');
  assert.deepEqual(heardFrom({ key: 'heard_from', label: 'How did you hear?', type: 'choice', options: ['Referral', 'Twitter / X'] }), { value: 'Referral', note: 'If the form asks who referred you, write EarnKit (earnkit.com).' });
  assert.ok(!p.need_you.includes('referral source'));
  // With no referral option, the other one (SPC).
  const spc = prefill(fromFile('spc-founder-fellowship-spring-2027'), facts).fields.find((x) => x.key === 'heard_from')!;
  assert.deepEqual([spc.from, spc.value], ['earnkit', 'Other']);
});

test('L18-4f: GitHub Secure\'s application_type and referral_details are untouched', async () => {
  const facts = await factsOf('earnkit');
  const by = Object.fromEntries(prefill(fromFile('github-secure-open-source-fund'), facts).fields.map((f) => [f.key, f]));
  for (const k of ['application_type', 'referral_details', 'referred_by']) {
    assert.notEqual(by[k].from, 'earnkit', k);
    assert.equal(by[k].value, null, k);
    assert.equal(by[k].note, undefined, k);
  }
});

test('L18-4g: Filecoin\'s additional (need "referral source with email") is untouched', async () => {
  const facts = await factsOf('earnkit');
  const f = prefill(fromFile('filecoin-open-grants'), facts).fields.find((x) => x.key === 'additional')!;
  assert.notEqual(f.from, 'earnkit');
  assert.equal(f.value, null);
  // The rule itself: more than the source, or a partner or alumni referral, is left as it is.
  const { heardFrom } = await import('./prefill');
  assert.equal(heardFrom({ key: 'referral', label: 'Referral', type: 'text', need: 'referral source with email' }), null);
  assert.equal(heardFrom({ key: 'referral', label: 'Referral partner name', type: 'text' }), null);
  assert.equal(heardFrom({ key: 'how', label: 'Where did you hear about us?', type: 'text' })?.value, 'EarnKit (earnkit.com)');
  assert.equal(heardFrom({ key: 'how', label: 'How did you hear?', type: 'choice', options: ['X', 'Friend'] }), null);
});

test('L47-5 (v6.1.19.1): a count or score field is never filled from the traction line; stars go to the agent from the repo, the rest to the builder', () => {
  const row = fromFile('herodevs-sustainability-fund');
  const line = 'Used weekly by a small group of outside users.';
  const withLine = recordWith({ traction: { line_pre_launch: line } }, ['traction.line_pre_launch']);
  for (const usage of [null, '1,240 distinct senders in 90 days']) {
    const by = Object.fromEntries(prefill(row, LINK_FACTS, rec(withLine, usage)).fields.map((f) => [f.key, f]));
    assert.equal(by.stars.label, '# of Stars');
    assert.deepEqual([by.stars.from, by.stars.value, by.stars.sources], ['agent', null, ['the star count on https://github.com/a/b']]);
    assert.equal(by.criticality_score.label, 'Criticality Score (if available)');
    assert.deepEqual([by.criticality_score.from, by.criticality_score.value], ['builder', null]);
    assert.equal(by.eol_users.label, 'Estimated number of End of Life users / downloads');
    assert.deepEqual([by.eol_users.from, by.eol_users.value], ['builder', null]);
  }
  // With no repo read (as reported), stars are the builder's too.
  const told = Object.fromEntries(prefill(row, { ...LINK_FACTS, as_reported: true, repo_url_basis: 'reported' }, rec(withLine)).fields.map((f) => [f.key, f]));
  assert.deepEqual([told.stars.from, told.stars.value], ['builder', null]);
  // A prose traction field still takes the line.
  const prose = rowWith([req({ key: 'traction', label: 'Traction', type: 'text', kind: 'traction', todo: 'your traction' })]);
  assert.equal(prefill(prose, LINK_FACTS, rec(withLine)).fields[0].value, line);
});

test('L47-7 (v6.1.22): the record\'s phone and country fill their fields; with none they stay the builder\'s', async () => {
  const row = fromFile('nlnet-open-call');
  const facts = await factsOf('earnkit');
  const record = mergeRecord(EMPTY_RECORD, { person: { name: 'Ada Lane', email: 'ada@example.com', phone: '+31 20 555 0100', based_country: 'NL' } }, 'builder', NOW).record;
  const pick = (fields: { key: string; value: string | null; from: string }[], key: string) => (({ value, from }) => ({ value, from }))(fields.find((f) => f.key === key)!);
  const fields = prefill(row, facts, { record, projectId: null, verifiedUsage: null }).fields;
  assert.deepEqual(pick(fields, 'phone'), { value: '+31 20 555 0100', from: 'record' });
  assert.deepEqual(pick(fields, 'country'), { value: 'Netherlands', from: 'record' });
  const bare = prefill(row, facts, { record: mergeRecord(EMPTY_RECORD, { person: { name: 'Ada Lane' } }, 'builder', NOW).record, projectId: null, verifiedUsage: null }).fields;
  assert.deepEqual(pick(bare, 'phone'), { value: null, from: 'builder' });
  assert.deepEqual(pick(bare, 'country'), { value: null, from: 'builder' });
  // A mobile field reads the phone too; telephone is not the whole word and stays the builder's.
  const mobile = rowWith([req({ key: 'mobile', label: 'Mobile', type: 'text', kind: 'contact', from: 'builder' }), req({ key: 'tel', label: 'Telephone', type: 'text', kind: 'contact', from: 'builder' })]);
  const m = prefill(mobile, facts, { record, projectId: null, verifiedUsage: null }).fields;
  assert.deepEqual([pick(m, 'mobile'), pick(m, 'tel')], [{ value: '+31 20 555 0100', from: 'record' }, { value: null, from: 'builder' }]);
  // #159: a builder who works from two countries: a country field fills the default (based_country), never the
  // location's whole text; a location field stays the builder's.
  const two = mergeRecord(EMPTY_RECORD, { person: { name: 'Ada Lane', based_country: 'US', location: 'United States; also works from India' } }, 'builder', NOW).record;
  const placed = rowWith([req({ key: 'res', label: 'Country of residence', type: 'text', kind: 'contact', from: 'builder' }), req({ key: 'loc', label: 'Location', type: 'text', kind: 'contact', from: 'builder' })]);
  const pl = prefill(placed, facts, { record: two, projectId: null, verifiedUsage: null }).fields;
  assert.deepEqual([pick(pl, 'res'), pick(pl, 'loc')], [{ value: 'United States', from: 'record' }, { value: null, from: 'builder' }]);
  // Fix round 1 (Minor 6): a company's country is not the person's.
  const org = rowWith(['Country of incorporation', 'Organisation country', 'Company country', 'Registered country'].map((label, n) => req({ key: `c${n}`, label, type: 'text', kind: 'contact', from: 'builder' })));
  assert.deepEqual(prefill(org, facts, { record, projectId: null, verifiedUsage: null }).fields.map((f) => f.value), [null, null, null, null]);
});
