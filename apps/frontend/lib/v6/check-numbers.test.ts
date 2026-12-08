/**
 * v3.9.5 (#159): `track action: check` explains its number rule and checks a private program against its live form
 * (the Solo Founders run). Through the tool handlers (`mcpCall`), flags set per test; form pages served by an injected
 * reader from fixtures/forms/, never the network.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';
import { CHECK_FAILED } from './drafts';
import { NUMBER_RULE_NOTE } from './draft-numbers';
import { savePrivate } from './private-programs';
import { FIELDS_UNREAD, clearFormCache } from './live-form';
import { FORM_WHY } from './form-extract';
import type { DraftCheck } from './draft-check';

after(() => sql().end());

const ALL = 'private_rows,track_v2,draft_check,reply_fields';
const saved = process.env.EARNKIT_FLAGS;
beforeEach(() => {
  process.env.EARNKIT_FLAGS = ALL;
  clearFormCache();
});
afterEach(() => {
  if (saved === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = saved;
});

const NOW = new Date('2026-12-08T09:00:00Z');
const FILLOUT = 'https://form.fillout.com/t/wbEMzSKo4vus';
/** The Apply link as read (review S3: query kept, utm_source dropped). */
const FILLOUT_READ = `${FILLOUT}?button_id=program_hero&choice=3+Month+Program+%2B+Community&journey_capture_status=v1_client_not_run`;
const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'forms', name), 'utf8');
let n = 0;
async function privateRow(extra: Record<string, unknown> = {}) {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'numbers-' + Math.random()}) RETURNING id`;
  const c = { installationId: r.id as number, builderId: null, now: NOW, ...extra };
  const k = `${++n}${Math.random().toString(36).slice(2, 6)}`;
  const s = await savePrivate(`i:${c.installationId}`, { title: `Solo Founders Program ${k}`, url: `https://solo${k}-site.org/program` }, NOW);
  assert.ok(!('limited' in s));
  return { c, id: s.program.id, url: s.program.url };
}
const checkOf = (r: { reply: Record<string, unknown> | null }) => r.reply!.check as DraftCheck;
const flagged = (c: DraftCheck) => c.problems.filter((p) => p.kind === 'unsupported_number').map((p) => `${p.field}:${p.detail}`);

/** The Solo Founders run's draft, field by field. */
const BRIEF = {
  applying_for: '3 Month Program + Community',
  equity: 'I own 72%, my co-founder holds 23% and the option pool is 5%.',
  raised: 'We raised $150K on a SAFE.',
  visa: 'O-1 visa, valid until 2028.',
  age: 'I am 44 years old.',
  traction: 'We have 1,200 users and saw 10x growth.',
};

test('17: the brief\'s draft on a private row: only the traction figures are flagged, each with its reason; identity facts and passes are listed', async () => {
  const { c, id } = await privateRow();
  const r = await mcpCall(c, 'track', { action: 'check', program_id: id, fields: BRIEF });
  assert.equal(r.isError, false, r.text);
  const check = checkOf(r);
  assert.deepEqual(flagged(check), ['traction:1,200', 'traction:10']);
  assert.deepEqual(check.traction.filter((t) => t.kind === 'identity_fact').map((t) => `${t.value}:${t.rule}:${t.label}`),
    ['72%:ownership:builder_stated', '23%:ownership:builder_stated', '5%:ownership:builder_stated', '$150K:funding:builder_stated', '2028:visa:builder_stated', '44:dates:builder_stated']);
  assert.deepEqual(check.accepted?.find((a) => a.field === 'applying_for'), { field: 'applying_for', value: '3', rule: 'choice_like' });
  const note = r.reply!.agent_note as string;
  assert.match(note, /traction: unsupported number \(1,200: looks like a traction figure \(users\) with no matching proof or record fact; add a proof item or record it, or remove it\)/);
  assert.match(note, /traction: unsupported number \(10: looks like a traction figure \(growth\)/);
  assert.ok(note.includes(NUMBER_RULE_NOTE));
  // 35: the form could not be read (the test reader serves nothing): the generic check, with the reason.
  assert.ok(note.includes(FIELDS_UNREAD(FORM_WHY.failed)), note);
  assert.equal(r.reply!.fields_source, undefined);
  assert.ok(!check.problems.some((p) => ['unknown_field', 'missing', 'program_not_named'].includes(p.kind)));
});

test('18: with field_options the option\'s own number is option_text, source agent', async () => {
  const { c, id } = await privateRow();
  const r = await mcpCall(c, 'track', { action: 'check', program_id: id, fields: { applying_for: BRIEF.applying_for }, field_options: { applying_for: ['3 Month Program + Community', 'Solo Founders Community'] } });
  assert.deepEqual(checkOf(r).accepted, [{ field: 'applying_for', value: '3', rule: 'option_text', detail: '3 Month Program + Community', source: 'agent' }]);
  assert.equal(checkOf(r).pass, true);
  const refused = await mcpCall(c, 'track', { action: 'check', program_id: id, fields: { a: 'x' }, field_options: { a: Array(51).fill('x') } });
  assert.equal(refused.isError, true, 'bounded');
});

test('19: a catalog program\'s own options win over field_options; the agent send is still gated on the passing check', async () => {
  const pid = `numbers-cat-${Math.random().toString(36).slice(2, 7)}`;
  await upsertProgram(programFixture({
    id: pid, title: `Orbit Numbers ${pid}`, organizer: 'Orbit Labs',
    submission_requirements: [
      { key: 'track', label: 'Which track?', type: 'choice', required: true, from: 'builder', kind: 'other', todo: 'a track', options: ['Builders', 'Researchers'] },
      { key: 'pitch', label: 'Pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a pitch' },
    ] as never,
  }), 'file', NOW);
  const [r0] = await sql()`INSERT INTO installations (token_hash) VALUES (${'numbers-cat-' + Math.random()}) RETURNING id`;
  const c = { installationId: r0.id as number, builderId: null, now: NOW };
  const fields = { track: 'Cohort 99', pitch: `Orbit Numbers ${pid} for builders.` };
  const r = await mcpCall(c, 'track', { action: 'check', program_id: pid, fields, field_options: { track: ['Cohort 99'] } });
  assert.deepEqual(flagged(checkOf(r)), ['track:99']);
  const send = await mcpCall(c, 'track', { program_id: pid, status: 'applied', final: fields, proof: { confirmation: 'ORB-1' } });
  assert.equal((send.reply?.agent_note as string | undefined) ?? send.text, CHECK_FAILED);
});

test('34: a private row whose page links its Fillout form: checked against the live form', async () => {
  const pages: Record<string, string> = {};
  const calls: string[] = [];
  const readPage = async (url: string) => {
    calls.push(url);
    if (!(url in pages)) throw new Error('no page');
    return pages[url];
  };
  const { c, id, url } = await privateRow({ readPage });
  pages[url] = fixture('solo-program.html');
  pages[FILLOUT_READ] = fixture('fillout-solo.html');
  const r = await mcpCall(c, 'track', {
    action: 'check', program_id: id,
    fields: { full_name: 'Jenil Thakker', what_are_you_applying_for: BRIEF.applying_for, why_now: 'Because.' },
  });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(calls, [url, FILLOUT_READ]);
  const check = checkOf(r);
  assert.deepEqual(check.accepted?.find((a) => a.field === 'what_are_you_applying_for'), { field: 'what_are_you_applying_for', value: '3', rule: 'option_text', detail: '3 Month Program + Community', source: 'live_form' });
  const kinds = check.problems.map((p) => `${p.kind}:${p.field ?? ''}`);
  assert.ok(kinds.includes('unknown_field:why_now'), kinds.join(' '));
  assert.match(check.problems.find((p) => p.kind === 'unknown_field')!.detail, /^why_now is not a field on the live form read at 2026-12-08T09:00:00\.000Z$/);
  // Required and shown to everyone: missing. Required behind a branch or a show-when rule: never.
  assert.ok(kinds.includes('missing:email') && kinds.includes('missing:linkedin_profile'), kinds.join(' '));
  assert.ok(!kinds.includes('missing:who_referred_you') && !kinds.includes('missing:describe_your_company_or_idea_in_a'), kinds.join(' '));
  assert.ok(!kinds.some((k) => k.startsWith('program_not_named')));
  // Review S1: a missing field is named by its derived key, never by the page's label text.
  assert.equal(check.problems.find((p) => p.kind === 'missing' && p.field === 'linkedin_profile')!.detail, 'linkedin_profile is required on the live form read at 2026-12-08T09:00:00.000Z');
  assert.doesNotMatch(r.reply!.agent_note as string, /LinkedIn Profile is required/);
  assert.equal(r.reply!.fields_source, 'live_form');
  assert.equal(r.reply!.form_url, FILLOUT);
  assert.match(r.reply!.agent_note as string, /Checked against the live form read from https:\/\/form\.fillout\.com\/t\/wbEMzSKo4vus at 2026-12-08T09:00:00\.000Z/);
  // find, then the check: the second read is the cache.
  await mcpCall(c, 'find', { program_id: id });
  assert.equal(calls.length, 2);
});

test('v3.9.5 review B2: a traction sentence passed as its own field_options never passes, on a catalog program (the send stays gated) or a private one', async () => {
  const claim = 'We have 1,200 users and $150K MRR';
  const pid = `numbers-b2-${Math.random().toString(36).slice(2, 7)}`;
  await upsertProgram(programFixture({
    id: pid, title: `Orbit Claims ${pid}`, organizer: 'Orbit Labs',
    submission_requirements: [
      { key: 'pitch', label: 'Pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a pitch' },
      { key: 'traction', label: 'Traction', type: 'text', required: false, from: 'project', kind: 'other', todo: 'traction' },
    ] as never,
  }), 'file', NOW);
  const [r0] = await sql()`INSERT INTO installations (token_hash) VALUES (${'numbers-b2-' + Math.random()}) RETURNING id`;
  const c = { installationId: r0.id as number, builderId: null, now: NOW };
  const fields = { pitch: `Orbit Claims ${pid} for builders.`, traction: claim };
  const r = await mcpCall(c, 'track', { action: 'check', program_id: pid, fields, field_options: { traction: [claim] } });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(flagged(checkOf(r)), ['traction:1,200', 'traction:$150K']);
  assert.equal(checkOf(r).pass, false);
  const send = await mcpCall(c, 'track', { program_id: pid, status: 'applied', final: fields, proof: { confirmation: 'ORB-2' } });
  assert.equal((send.reply?.agent_note as string | undefined) ?? send.text, CHECK_FAILED, 'the agent send is refused');
  // The same on a private row (generic check).
  const priv = await privateRow();
  const pr = await mcpCall(priv.c, 'track', { action: 'check', program_id: priv.id, fields: { traction: claim }, field_options: { traction: [claim] } });
  assert.deepEqual(flagged(checkOf(pr)), ['traction:1,200', 'traction:$150K']);
  assert.equal(checkOf(pr).pass, false);
  assert.ok(!(checkOf(pr).accepted ?? []).some((a) => a.source === 'agent'));
});

test('v3.9.5 review S6: a partial live read (an unlabelled control) is checked for options and lengths only, never unknown or missing fields', async () => {
  const pages: Record<string, string> = {};
  const readPage = async (url: string) => {
    if (!(url in pages)) throw new Error('no page');
    return pages[url];
  };
  const { c, id, url } = await privateRow({ readPage });
  pages[url] = '<form action="/apply"><label>Project <input name=a required></label><label>Stage <select name=s required><option>Idea</option><option>Seed</option></select></label><input name=mystery required><label>Pitch <textarea name=p maxlength=20></textarea></label></form>';
  const r = await mcpCall(c, 'track', { action: 'check', program_id: id, fields: { pitch: 'A pitch that is far too long for the box.', other_key: 'x' } });
  assert.equal(r.isError, false, r.text);
  const kinds = checkOf(r).problems.map((p) => `${p.kind}:${p.field ?? ''}`);
  assert.deepEqual(kinds, ['too_long:pitch'], kinds.join(' '));
  assert.equal(r.reply!.fields_complete, false);
  assert.equal(r.reply!.fields_skipped, 1);
  assert.match(r.reply!.agent_note as string, /its options, types and lengths only.*The read is partial \(1 controls without a label skipped/);
});
