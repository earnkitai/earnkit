import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import MeView from '../../app/me/MeView';
import { withoutFlag } from '../v5/fixtures/flags';
import { sql } from '../v5/db';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { connectInstallation, markNextNeeds, saveInstallation } from '../v5/installations';
import { ME_ABOUT } from '../v5/site-copy';
import { getRecord, linkInstallation, saveRecord, upsertBuilder } from './builders';
import { meData } from './me-view';
import { mergeRecord } from './record';

/** v3.8 G-B I G (`form`): About you shows what is known with its source, then only what is missing; the form is behind Edit. */
after(() => sql().end());
(globalThis as { React?: typeof React }).React = React;
process.env.EARNKIT_AUTH_SECRET = 'me-about-secret-0123456789abcdef0123456789';
const NOW = new Date('2026-11-30T12:00:00Z');

async function withForm<T>(fn: () => Promise<T>): Promise<T> {
  const saved = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = [saved ?? '', 'form'].filter(Boolean).join(',');
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
}

let gh = 990_000;
async function linkedBuilder() {
  const token = 'about-' + Math.random();
  await saveInstallation(token, 'About Agent');
  const caller = await connectInstallation(token);
  assert.ok(caller);
  const b = await upsertBuilder({ github_id: ++gh, login: 'jenil' + gh, name: 'Jenil', avatar_url: null }, NOW);
  await linkInstallation(caller.id, b.id, NOW);
  return { b, installationId: caller.id };
}

/** The part of the About you card before the Edit disclosure, and the disclosure itself. */
function aboutParts(html: string) {
  const card = html.slice(html.indexOf('id="person"'), html.indexOf('id="team"'));
  const edit = card.indexOf('<details data-about-edit=""');
  assert.ok(edit > 0, 'the Edit disclosure is in the card');
  return { before: card.slice(0, edit), edit: card.slice(edit) };
}

test('known facts render filled with their source; only the record tool\'s missing items list, with no inputs', () => withForm(async () => {
  const { b, installationId } = await linkedBuilder();
  // The agent set the name and bio; the builder set the location.
  const ctx = { installationId, builderId: b.id, now: NOW };
  await mcpCall(ctx, 'record', { set: { person: { name: 'Jenil Thakker', bio: 'Builds EarnKit.' } } });
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { person: { location: 'Mumbai' } }, 'builder', NOW).record, NOW);
  await markNextNeeds(installationId, ['your email', 'your deck']);

  const data = await meData(b, NOW, 'sess');
  const html = renderToStaticMarkup(React.createElement(MeView, { data, problem: null }));
  const { before, edit } = aboutParts(html);

  for (const [label, value, source] of [
    ['GitHub', b.login!, ME_ABOUT.fromGithub],
    ['Name', 'Jenil Thakker', 'From your agent'],
    ['Short bio', 'Builds EarnKit.', 'From your agent'],
    ['Location', 'Mumbai', ME_ABOUT.byYou],
  ]) {
    assert.match(before, new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*><span[^>]*>${value}</span><span[^>]*>${source}</span>`), label);
  }
  // An empty field is not shown as known.
  assert.doesNotMatch(before, /<dt[^>]*>Phone<\/dt>/);

  // The same list record get gives the agent.
  const get = await mcpCall(ctx, 'record', { get: true });
  assert.deepEqual(data.about!.missing, get.reply!.missing);
  assert.deepEqual(data.about!.missing, ['your email', 'your deck']);
  const list = /<ul data-about-missing=""[^>]*>(.*?)<\/ul>/.exec(before);
  assert.ok(list);
  assert.equal(list[1], '<li>your email</li><li>your deck</li>');
  assert.ok(before.includes(ME_ABOUT.asks));

  // No inputs outside the disclosure, and it is closed by default.
  assert.doesNotMatch(before, /<(input|select|textarea)\b/);
  assert.match(edit, /^<details data-about-edit=""(?! open)[^>]*><summary[^>]*>Edit these yourself<\/summary>/);
  assert.match(edit, /name="person\.email"/);
}));

test('a missing item the record now holds leaves the list; nothing missing says so', () => withForm(async () => {
  const { b, installationId } = await linkedBuilder();
  await markNextNeeds(installationId, []);
  const html = renderToStaticMarkup(React.createElement(MeView, { data: await meData(b, NOW, 'sess'), problem: null }));
  const { before } = aboutParts(html);
  assert.ok(before.includes(ME_ABOUT.nothing));
  assert.ok(!before.includes(ME_ABOUT.asks));
}));

test('an X-only builder\'s handle is known from X sign-in; Edit opens after a person save or a refusal there', () => withForm(async () => {
  const { b } = await linkedBuilder();
  const data = await meData({ ...b, login: null, github_id: null, x_user_id: '42', x_handle: 'jenil_x' }, NOW, 'sess');
  assert.deepEqual(data.about!.known, [{ label: 'X handle', value: '@jenil_x', source: ME_ABOUT.fromX }]);
  const saved = renderToStaticMarkup(React.createElement(MeView, { data, problem: null, saved: 'person' }));
  assert.match(aboutParts(saved).edit, /^<details data-about-edit="" open=""/);
  const refused = renderToStaticMarkup(React.createElement(MeView, { data, problem: 'Email: bad.', at: 'person' }));
  assert.match(aboutParts(refused).edit, /^<details data-about-edit="" open=""/);
}));

test('flag off: About you is the form, as on main', () => withoutFlag('form', async () => {
  const { b } = await linkedBuilder();
  const data = await meData(b, NOW, 'sess');
  assert.equal(data.about, null);
  const html = renderToStaticMarkup(React.createElement(MeView, { data, problem: null }));
  const card = html.slice(html.indexOf('id="person"'), html.indexOf('id="team"'));
  assert.ok(!card.includes('data-about-edit'));
  assert.match(card, /name="person\.name"/);
}));
