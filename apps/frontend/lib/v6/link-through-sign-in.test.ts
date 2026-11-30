/**
 * v3.8 G-B J B: signing in from a /link page lands on the confirm for that code, never on /me with the link pending.
 * Builder report (Nov 30 2026, installation 27): /link/<code>, Continue with GitHub, then /me signed in and not linked.
 * The trace: the callback sends the builder to /me?link=<code>; with `form` on and no consent saved yet (a first
 * sign-in), /me redirected to /me/start without the code, and saving the form went to /me without it too.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sql } from '../v5/db';
import { getRecord } from './builders';
import { githubOAuthFetch } from './fixtures/github-oauth';
import { callbackGet, createLinkCode, linkPost as linkButton } from './link-routes';
import { consentPost, linkPost as meLinkPost } from './me-routes';
import { csrfToken, meData } from './me-view';
import { meConsent } from './consent';
import { sessionBuilder } from './sessions';

after(() => sql().end());

const SECRET = 'gbjb-test-secret-0123456789abcdef0123456';
const NOW = new Date('2026-11-30T09:00:00Z');
const DAY = NOW.toISOString().slice(0, 10);
const ORIGIN = 'https://earnkit.test';
const ENV = { GITHUB_OAUTH_CLIENT_ID: 'Iv1.client', GITHUB_OAUTH_CLIENT_SECRET: 'shh-secret', EARNKIT_AUTH_SECRET: SECRET, EARNKIT_URL: ORIGIN };
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries([...Object.keys(ENV), 'EARNKIT_FLAGS'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, ENV);
  process.env.EARNKIT_FLAGS = 'form';
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

let ip = 10;
let gh = 61_000;
const req = (path: string, o: { method?: string; cookie?: string; body?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method: o.method ?? 'GET',
    headers: {
      'x-real-ip': `203.0.113.${++ip}`,
      origin: ORIGIN,
      ...(o.cookie ? { cookie: o.cookie } : {}),
      ...(o.body !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    ...(o.body !== undefined ? { body: o.body } : {}),
  });
const install = async (name: string) =>
  ((await sql()`INSERT INTO installations (token_hash, client_name, created_at) VALUES (${'gbjb-' + Math.random()}, ${name}, ${NOW}) RETURNING id`)[0].id as number);
const builderOf = async (id: number) => (await sql()`SELECT builder_id FROM installations WHERE id = ${id}`)[0].builder_id as number | null;
const form = (f: Record<string, string>) => new URLSearchParams(f).toString();

/** /link/<code>, Continue with GitHub, GitHub's return: the session cookie and where the callback sent the browser. */
async function signInFromLink(code: string) {
  const button = await linkButton(req(`/link/${code}/confirm`, { method: 'POST' }), code, { now: NOW });
  const state = new URL(button.headers.get('location')!).searchParams.get('state')!;
  const nonce = button.headers.get('set-cookie')!.split(';')[0];
  const user = { id: ++gh, login: `gbjb${gh}`, name: 'Jenil', avatar_url: null };
  const r = await callbackGet(req(`/auth/github/callback?code=gh&state=${encodeURIComponent(state)}`, { cookie: nonce }), { now: NOW, gh: githubOAuthFetch(user).fetch });
  const session = r.headers.getSetCookie()[0].split(';')[0];
  const builder = (await sessionBuilder(session, NOW))!;
  return { location: r.headers.get('location')!, session, builder, csrf: csrfToken(builder.id, DAY, SECRET, session.split('=')[1]) };
}

test('G-B J B: a first sign-in from /link goes through the form and lands on the confirm for that code, which links', async () => {
  const { startPath } = await import('./consent');
  const id = await install('Jenil Claude Code (earnkit)');
  const code = await createLinkCode(id, NOW);
  const s = await signInFromLink(code);
  assert.equal(s.location, `/me?link=${code}`);
  // /me: no consent yet, so the form first; the code goes with it.
  assert.equal((await meConsent(s.builder.id)).start, true);
  const start = startPath(new URL(s.location, ORIGIN).searchParams.get('link'));
  assert.equal(start, `/me/start?link=${code}`);
  // The form posts the code back (a hidden field); a refused save keeps it, a saved one lands on /me?link=<code>.
  const refused = await consentPost(req('/me/consent', { method: 'POST', cookie: s.session, body: form({ csrf: s.csrf, action: 'save', link: code }) }), { now: NOW });
  assert.equal(refused.headers.get('location'), `/me/start?e=adult&link=${code}`);
  const done = await consentPost(req('/me/consent', { method: 'POST', cookie: s.session, body: form({ csrf: s.csrf, action: 'save', fill: 'on', adult: 'yes', link: code }) }), { now: NOW });
  assert.equal(done.status, 303);
  const back = new URL(done.headers.get('location')!, ORIGIN);
  assert.equal(back.pathname, '/me');
  assert.equal(back.searchParams.get('link'), code);
  assert.ok(back.searchParams.get('note'));
  assert.ok((await getRecord(s.builder.id)).consent);
  // /me?link=<code> is the confirm step: it names the agent and carries the code; nothing is linked yet.
  const banner = (await meData(s.builder, NOW, 'sess', back.searchParams.get('link'))).link;
  assert.equal(banner?.code, code);
  assert.equal(banner?.title, 'Link "Jenil Claude Code" to your GitHub account?');
  assert.equal(await builderOf(id), null);
  // Confirm: linked.
  const linked = await meLinkPost(req('/me/link', { method: 'POST', cookie: s.session, body: form({ csrf: s.csrf, code, action: 'link' }) }), { now: NOW });
  assert.equal(linked.status, 303);
  assert.equal(await builderOf(id), s.builder.id);
});

test('G-B J B: the /me and /me/start pages carry the code through the form', () => {
  const me = readFileSync(new URL('../../app/me/page.tsx', import.meta.url), 'utf8');
  assert.match(me, /redirect\(startPath\(one\(q\.link\)\)\)/);
  const start = readFileSync(new URL('../../app/me/start/page.tsx', import.meta.url), 'utf8');
  assert.match(start, /<input type="hidden" name="link" value=\{link\} \/>/);
  assert.match(start, /const link = startLink\(/);
});

test('G-B J B (no open redirect): only a code-shaped value goes on, as a query on our own path', async () => {
  const { startPath, startLink } = await import('./consent');
  const id = await install('Jenil agent');
  const code = await createLinkCode(id, NOW);
  const s = await signInFromLink(code);
  assert.equal(startPath(null), '/me/start');
  assert.equal(startPath(undefined), '/me/start');
  const bad = ['//evil.example', 'https://evil.example/x', '/\\evil.example', `${code}&x=1`, `${code}#x`, `${code}/..`, 'javascript:alert(1)', '%2F%2Fevil.example', 'a'.repeat(23), ''];
  for (const link of bad) {
    assert.equal(startPath(link), '/me/start', link);
    assert.equal(startLink(link), null, link);
    const r = await consentPost(req('/me/consent', { method: 'POST', cookie: s.session, body: form({ csrf: s.csrf, action: 'save', adult: 'yes', link }) }), { now: NOW });
    const to = r.headers.get('location')!;
    assert.ok(to.startsWith('/me?') && !to.startsWith('//'), to);
    assert.equal(new URL(to, ORIGIN).origin, ORIGIN);
    assert.equal(new URL(to, ORIGIN).searchParams.get('link'), null, link);
    const refused = await consentPost(req('/me/consent', { method: 'POST', cookie: s.session, body: form({ csrf: s.csrf, action: 'save', link }) }), { now: NOW });
    assert.equal(refused.headers.get('location'), '/me/start?e=adult', link);
  }
  // A code that is shaped right but is not live still only reaches /me's own banner, which says what it is.
  assert.equal(startPath('Q'.repeat(22)), `/me/start?link=${'Q'.repeat(22)}`);
});
