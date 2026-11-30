/**
 * v3.8 G-B verification M2: `record get` said "Your record has 3 of 20 items." for a record holding about you (nine
 * fields), the company (six), consent and a project with its one-liner, description and links, but no answers. The
 * count was over what open programs ask (name, email, a project link, then one item per answer kind and document any
 * open form asks), so most of what the builder had saved was never counted and the 20 was not the record's.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { connectInstallation, saveInstallation } from '../v5/installations';
import { linkInstallation, saveRecord, upsertBuilder } from './builders';
import { BuilderRecord, EMPTY_RECORD, filledItems } from './record';

after(() => sql().end());
const NOW = new Date('2026-11-30T12:00:00Z');

/** The record as production held it (G-B verification): no answers, no documents, no traction. */
const PROD = BuilderRecord.parse({
  person: {
    name: 'Jenil', email: 'jenil@example.com', x: 'jenil', linkedin: 'https://www.linkedin.com/in/jenil', location: 'Toronto',
    timezone: 'America/Toronto', phone: '+1 416 555 0100', bio: 'Builds EarnKit.', technical: true,
  },
  company: { name: 'EarnKit Inc.', incorporated: true, jurisdiction: 'Delaware', raised_usd: 0, raised_from: 'nobody yet', stage: 'launched' },
  projects: [{
    id: 'earnkit', name: 'EarnKit', one_liner: 'Grants and hackathons matched to your project.',
    description: 'EarnKit reads a project and finds what it can apply to. EarnKit has no BNB Chain deploy.',
    repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com',
    // EarnKit's own read stamps are not the builder's items.
    evidence_read_at: '2026-11-30T00:00:00.000Z', repo_id: 1,
  }],
  consent: { fill: true, submit: true, list: true, corpus: false, adult: true, at: '2026-11-29T00:00:00.000Z', version: '1' },
});

async function linkedWith(record: BuilderRecord) {
  const token = 'count-' + Math.random();
  await saveInstallation(token, 'Count Agent');
  const caller = (await connectInstallation(token))!;
  const b = await upsertBuilder({ github_id: 900_000 + Math.floor(Math.random() * 99_999), login: 'count' + Math.random().toString(36).slice(2, 8), name: 'Jenil', avatar_url: null }, NOW);
  await linkInstallation(caller.id, b.id, NOW);
  await saveRecord(b.id, record, NOW);
  return { installationId: caller.id, builderId: b.id, now: NOW };
}

test('each filled field is one item: about you, the company, the project; consent, settings and read stamps are not', () => {
  assert.equal(filledItems(EMPTY_RECORD), 0);
  // 9 about you + 6 company + 5 project (name, one-liner, description, repo, site).
  assert.equal(filledItems(PROD), 20);
  const more = BuilderRecord.parse({
    ...PROD,
    team: [{ name: 'Ada' }],
    docs: { deck_url: 'https://earnkit.com/deck.pdf', other: [{ label: 'pitch', url: 'https://earnkit.com/pitch.pdf' }] },
    traction: { line_pre_launch: '40 builders a week.' },
    answers: { problem: { text: 'Builders miss grants.', written_by: 'builder' } },
    projects: [{ ...PROD.projects[0], answers: { solution: { text: 'Read the repo, match the programs.', written_by: 'agent' } } }],
  });
  assert.equal(filledItems(more), 20 + 1 + 2 + 1 + 1 + 1);
});

test('G-B repro M2: record get counts what the record holds, never "3 of 20"', async () => {
  const c = await linkedWith(PROD);
  const g = await mcpCall(c, 'record', { get: true });
  assert.equal(g.isError, false, g.text);
  assert.equal(g.reply!.show_to_builder, 'Your record has 20 items.');
  // Before any find nothing is named missing, and the line claims nothing missing either.
  assert.deepEqual(g.reply!.missing, []);
  const empty = await mcpCall(await linkedWith(EMPTY_RECORD), 'record', { get: true });
  assert.equal(empty.reply!.show_to_builder, 'Your record is empty.');
});
