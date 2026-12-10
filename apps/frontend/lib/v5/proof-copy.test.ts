import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import * as React from 'react';
import { LLMS_TEXT, llmsText } from './llms';
import { DOCS_DESCRIPTION, DOCS_SCREEN, DOCS_SEES, HERO_SUB, HERO_TITLE, STEPS } from './site-copy';
import { FIND_DESCRIPTION, SCREEN_DESCRIPTION } from './tool-text';
import * as P from './proof-copy';
import Hero from '../../app/components/landing/Hero';
import Steps from '../../app/components/landing/Steps';
import DocsView from '../../app/grants/docs/DocsView';

/** v3.9 proof-first PR4 (#159): the pitch copy `proof_first` switches. */
// tsx compiles the components without the automatic JSX runtime, so they need React in scope (as pages.test.ts).
(globalThis as { React?: typeof React }).React = React;

const ON = { EARNKIT_FLAGS: 'proof_first' };
const OFF = { EARNKIT_FLAGS: '' };
const ROOT = join(__dirname, '..', '..', '..', '..');

/** Never a winner promise, a volume pitch, a token, or an em dash (no-token.test.ts checks the launch wording itself). */
const BANNED = /picks? winners|win more|guarantee|best applicants|\btokens?\b|\u2014/i;
/** The credential phrases the README and the pilot doc carry (no-token.test.ts lets the same through). */
const CREDENTIAL = /\b(OAuth|form|personal|GitHub) tokens?\b/gi;

const pitch = (env: Record<string, string>): [string, string][] => [
  ['hero title', P.heroTitle(env)],
  ['hero sub', P.heroSub(env)],
  ...P.steps(env).map((s, i) => [`step ${i + 1}`, s] as [string, string]),
  ['docs description', P.docsDescription(env)],
  ['docs sees', JSON.stringify(P.docsSees(env))],
  ['docs screen', P.docsScreen(env).text],
  ['find', P.findDescription(env)],
  ['screen', P.screenDescription(env)],
  ['llms.txt', llmsText(env)],
];

test('no pitch string, llms.txt, tool description or README says it picks winners, pitches volume, a token or an em dash', () => {
  const files = ['README.md', 'integrations/cursor-plugin/README.md', 'integrations/cursor-plugin/earnkit/README.md',
    'integrations/cursor-plugin/earnkit/skills/what-can-i-earn/SKILL.md', 'docs/screening-pilot.md'];
  const texts: [string, string][] = [...pitch(ON), ...pitch(OFF), ...files.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')] as [string, string])];
  const bad = texts.filter(([, t]) => BANNED.test(t.replace(CREDENTIAL, ''))).map(([f]) => f);
  assert.deepEqual(bad, []);
});

test('flag on: the hero, llms.txt, the docs screening card and the screen description hold the sort line', () => {
  assert.equal(P.SORT_LINE, 'EarnKit sorts applicants by verifiable traction and team, with the evidence linked.');
  for (const [name, t] of [['hero sub', P.heroSub(ON)], ['llms.txt', llmsText(ON)], ['docs screen', P.docsScreen(ON).text], ['screen', P.screenDescription(ON)]])
    assert.ok(t.includes(P.SORT_LINE), name);
  assert.notEqual(P.heroTitle(ON), HERO_TITLE);
});

test('flag on: proof comes from the agent and public sources, onchain optional, not an analytics tool', () => {
  const sees = P.docsSees(ON).can;
  assert.match(sees, /not an analytics tool: your agent reads your repo, and EarnKit checks public sources\. Onchain is optional\.$/);
  assert.ok(llmsText(ON).includes(sees));
  assert.match(P.findDescription(ON), /chains only when the project is onchain/);
  assert.match(P.screenDescription(ON), /contracts: \[\{ chain, address \}\] \(only for onchain projects\)/);
  assert.ok(llmsText(ON).includes(`- find: ${P.findDescription(ON)}\n`));
  assert.ok(llmsText(ON).includes(`- screen: ${P.screenDescription(ON)}\n`));
});

test('flag off: every string is main\'s', () => {
  assert.equal(P.heroTitle(OFF), HERO_TITLE);
  assert.equal(P.heroSub(OFF), HERO_SUB);
  assert.deepEqual(P.steps(OFF), STEPS);
  assert.equal(P.docsDescription(OFF), DOCS_DESCRIPTION);
  assert.deepEqual(P.docsSees(OFF), DOCS_SEES);
  assert.deepEqual(P.docsScreen(OFF), DOCS_SCREEN);
  assert.equal(P.findDescription(OFF), FIND_DESCRIPTION);
  assert.equal(P.screenDescription(OFF), SCREEN_DESCRIPTION);
  assert.equal(llmsText(OFF), LLMS_TEXT);
  assert.equal(HERO_TITLE, 'Get funded for what you ship.');
  assert.ok(!LLMS_TEXT.includes(P.SORT_LINE));
});

test('the pages render the flag\'s strings from EARNKIT_FLAGS at render time', () => {
  const saved = process.env.EARNKIT_FLAGS;
  try {
    for (const env of [ON, OFF]) {
      process.env.EARNKIT_FLAGS = env.EARNKIT_FLAGS;
      const html = renderToStaticMarkup(React.createElement(React.Fragment, null, React.createElement(Hero, { chip: null }), React.createElement(Steps), React.createElement(DocsView)));
      for (const t of [P.heroTitle(env), P.heroSub(env), ...P.steps(env), P.docsScreen(env).text, P.docsSees(env).can])
        assert.ok(html.includes(t.replace(/'/g, '&#x27;')), t);
    }
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
});
