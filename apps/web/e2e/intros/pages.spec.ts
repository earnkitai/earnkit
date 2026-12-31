import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { db, signIn } from '../helpers/booking';
import { look, slowScripts } from '../helpers/look';
import { answer, be, button, byEmail, clean, code, codeFor, FOUNDER, link, mails, match, pair, PERSON, raw, reach, signLink, stateOf, title } from './helpers';

// The questions, the links from emails, the list with its settings, and the home page.

// One after another in one database (workers: 1).
test.beforeEach(clean);

test('one question at a time: Back, the browser’s Back, a reload, and their own words', async ({ page }) => {
  await page.goto('/intro');
  await expect(button(page, 'Next')).toBeDisabled();
  await button(page, 'Someone else').click();
  await expect(button(page, 'Next')).toBeDisabled();
  await page.getByLabel('Who is it?').fill('Farmers');
  await button(page, 'Developers').click();
  await button(page, 'Next').click();
  await title(page, 'Which one are you?');
  await expect(page.locator('h1')).toBeFocused();
  await button(page, 'Startup founder').click();
  await button(page, 'Security').click();
  await title(page, 'Anything you need right now?');
  // What they build themselves is not offered.
  await expect(button(page, 'Security')).toHaveCount(0);
  await page.reload();
  await title(page, 'Anything you need right now?');
  // After a reload Next fetches the step it goes back to. A second Back before that is done makes it load the whole page again.
  const fetched = page.waitForResponse((r) => r.url().includes('q=build'));
  await button(page, 'Back').click();
  await title(page, 'What do you build?');
  await expect(button(page, 'Security')).toHaveAttribute('aria-pressed', 'true');
  await (await fetched).finished();
  await page.waitForTimeout(300);
  await page.goBack();
  await title(page, 'Which one are you?');
  await page.goto('/intro');
  await expect(button(page, 'Developers')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Who is it?')).toHaveValue('Farmers');
  await look(page, 'who');
});

test('at most three, and a new one takes the place of the oldest', async ({ page }) => {
  await page.goto('/intro');
  for (const m of ['Startup founders', 'Crypto founders', 'Developers', 'AI teams']) await button(page, m).click();
  await expect(page.locator('.itile[aria-pressed=true]')).toHaveText(['Crypto founders', 'Developers', 'AI teams']);
});

test('the card has one height for every question', async ({ page }) => {
  for (const size of [{ width: 1280, height: 800 }, { width: 1145, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    const heights = new Set<number>();
    const measure = async () => heights.add(Math.round((await page.locator('.icard').boundingBox())!.height));
    for (const q of ['who', 'you', 'build', 'need', 'reach']) {
      await page.goto(`/intro?q=${q}`);
      await measure();
    }
    expect([...heights], String(size.width)).toHaveLength(1);
  }
});

test('an address with a question whose answers are gone starts where they stopped', async ({ page }) => {
  await page.goto('/intro?q=reach');
  await title(page, 'Who would you love to meet?');
  await page.goto('/intro?q=code');
  await title(page, 'Who would you love to meet?');
  await page.goto('/intro?meet=crypto');
  await title(page, 'Which one are you?');
  await button(page, 'Back').click();
  await expect(button(page, 'Crypto founders')).toHaveAttribute('aria-pressed', 'true');
});

test('the code: wrong, pasted with a space, a new one, and the page keeps no token', async ({ page }) => {
  await answer(page, FOUNDER);
  await button(page, 'Use email instead').click();
  await reach(page, FOUNDER, true);
  const box = page.getByLabel('Your six digits');
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('autocomplete', 'one-time-code');
  await expect(box).toHaveAttribute('inputmode', 'numeric');
  const first = await codeFor(page, FOUNDER.email);
  await box.fill(first === '000000' ? '000001' : '000000');
  const wrong = 'That code doesn’t work. Check it, or ask for a new one.';
  await expect(page.locator('#ierr')).toHaveText(wrong);
  const waiting = (await page.context().cookies()).find((c) => c.name === 'kit_intro_waiting')!;
  expect(waiting).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
  expect(await page.content()).not.toContain(waiting.value.slice(0, 30));
  await button(page, 'Send a new code').click();
  await expect(page.getByRole('status')).toHaveText('A new one is on its way.');
  await expect.poll(async () => (await mails(page, FOUNDER.email)).length).toBeGreaterThan(1);
  const second = await codeFor(page, FOUNDER.email);
  // An old one answers just like a wrong one.
  if (first !== second) {
    await box.fill(first);
    await expect(page.locator('#ierr')).toHaveText(wrong);
  }
  await page.reload();
  await title(page, 'Check your email');
  await page.getByLabel('Your six digits').pressSequentially(`${second.slice(0, 3)} ${second.slice(3)}`);
  await title(page, 'You’re in.');
  const kept = (await page.context().cookies()).filter((c) => c.name.startsWith('kit_intro'));
  expect(kept.map((c) => [c.name, c.httpOnly])).toEqual([['kit_intro', true]]);
});

test('someone who comes back sees their answers, and a sign-in that failed brings them back', async ({ page }) => {
  await byEmail(page, PERSON);
  await page.goto('/intro');
  await expect(button(page, 'Online stores')).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/intro?q=reach');
  await expect(page.getByLabel('Your email')).toHaveValue(PERSON.email);
  await expect(page.getByLabel('Your name')).toHaveValue(PERSON.name!);
  await expect(page.getByText('starts a new profile')).toHaveCount(0);
  await page.getByLabel('Your email').fill('new@two.example');
  await expect(page.getByText('Another address starts a new profile.')).toBeVisible();
  await page.context().clearCookies();
  // No X app here, so signing in fails.
  await page.goto('/x/start?next=%2Fintro%3Fq%3Dreach');
  expect(page.url()).toContain('/intro?q=reach&signin=failed');
});

test('on a slow phone the button waits, and nothing is lost', async ({ page }) => {
  const slow = await slowScripts(page);
  await page.goto('/intro', { waitUntil: 'commit' });
  await expect(button(page, 'Next')).toBeDisabled();
  slow.release();
  await slow.ready('.itile:first-child');
  await button(page, 'Developers').click();
  await expect(button(page, 'Next')).toBeEnabled();
});

test('what they type before the page is interactive stays', async ({ page }) => {
  await signIn(page, 'maya_builds', '/');
  const slow = await slowScripts(page);
  await page.goto('/intro?q=reach', { waitUntil: 'commit' });
  await page.getByLabel('Your website').fill('one.example');
  await page.getByLabel('Your email').fill(FOUNDER.email);
  slow.release();
  await slow.ready('h1');
  // Their answers to the other questions are not here, so it starts there; what they typed is kept for later.
  await title(page, 'Who would you love to meet?');
  await button(page, 'Developers').click();
  await button(page, 'Next').click();
  await button(page, 'Startup founder').click();
  await button(page, 'Security').click();
  await button(page, 'Not right now').click();
  await expect(page.getByLabel('Your website')).toHaveValue('one.example');
  await expect(page.getByLabel('Your email')).toHaveValue(FOUNDER.email);
});

test('a link from an email leaves a clean address and one HttpOnly cookie, and decides nothing', async ({ page }) => {
  const id = await pair();
  await match(page);
  await page.context().clearCookies();
  const at = await code();
  const token = signLink({ kind: 'intro', personId: id.person, email: PERSON.email, code: at });
  const res = await page.request.get(`/intro/open?l=${token}&say=met`, { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  expect(new URL(res.headers().location).pathname + new URL(res.headers().location).search).toBe(`/i/${at}?say=met`);
  expect(res.headers()['set-cookie']).toMatch(/^kit_intro_at_[a-z2-7]{10}=.*HttpOnly.*SameSite=lax/i);
  await page.goto(`/intro/open?l=${token}`);
  await title(page, 'Want to meet First name?');
  expect(page.url()).not.toContain('l=');
  expect(await page.content()).not.toContain(token);
  expect(await stateOf()).toBe('asked');
  // It opens its own intro and their settings, not the list of somebody else's.
  await page.goto('/intros');
  await expect(page.locator('.irow')).toHaveCount(1);
});

test('a changed, old, waiting or stop link opens nothing', async ({ page }) => {
  const id = await pair();
  const p = { personId: id.founder, email: FOUNDER.email };
  const old = signLink({ kind: 'person', ...p }, new Date(Date.now() - 31 * 86_400_000));
  for (const l of [old, `${signLink({ kind: 'person', ...p })}x`, signLink({ kind: 'waiting', ...p }), signLink({ kind: 'off', ...p }), '']) {
    await page.goto(`/intro/open?l=${l}`);
    await title(page, 'That link is too old.');
    expect(await page.context().cookies()).toEqual([]);
  }
});

test('a stranger and an unknown code get the same page, never cached or indexed', async ({ page }) => {
  await pair();
  await match(page);
  await page.context().clearCookies();
  for (const path of [`/i/${await code()}`, '/i/aaaaaaaaaa']) {
    const res = await page.goto(path);
    expect(res!.status()).toBe(404);
    await title(page, 'We can’t open this here.');
    await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute('content', /noindex/);
  }
  const res = await page.request.get('/intros');
  expect(res.headers()['cache-control']).toContain('no-store');
  expect(await res.text()).toMatch(/name="robots" content="noindex/);
});

test('settings: shown, emails off and on again with a code, and signing out', async ({ page }) => {
  const id = await pair({ x: true });
  await db((sql) => sql`update kit.intro_people set photo_url = '/fixtures/maya_builds.png' where id = ${id.founder}`);
  await be(page, id.founder, FOUNDER.email);
  await expect(page.locator('nav').getByRole('link', { name: 'Your intros' })).toBeVisible();
  await look(page, 'intros');
  const show = page.getByRole('switch', { name: /Show me/ });
  await expect(page.locator('main')).toContainText('once we’ve had a look');
  await show.click();
  await expect.poll(async () => (await db((sql) => sql`select shown from kit.intro_people where id = ${id.founder}`))[0].shown).toBe(true);
  const emails = page.getByRole('switch', { name: /Emails/ });
  await emails.click();
  await expect(emails).not.toBeChecked();
  await expect(page.getByText('Off, so we can’t introduce you.')).toBeVisible();
  await button(page, 'Sign out').click();
  await expect(page.locator('nav').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect((await page.context().cookies()).filter((c) => c.name.startsWith('kit_') && c.value)).toEqual([]);

  // X accounts turn them on in their own session.
  await signIn(page, 'maya_builds', '/intros');
  await page.getByRole('switch', { name: /Emails/ }).click();
  await title(page, 'Check your email');
  await page.getByLabel('Your six digits').fill(await codeFor(page, FOUNDER.email));
  await title(page, 'You’re in.');
  await page.goto('/intros');
  await expect(page.getByRole('switch', { name: /Emails/ })).toBeChecked();
});

test('the home page: nobody at all, then only who turned it on, with nothing about what they look for', async ({ page }) => {
  await page.goto('/');
  await title(page, "Meet the people you're building for.");
  await expect(page.locator('.wk')).toHaveCount(0);
  await expect(page.locator('nav .btn, nav .navbtn').filter({ hasNotText: 'Get an intro' })).toHaveCount(0);
  await look(page, 'home-0');
  const id = await pair({ x: true });
  const logo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await db((sql) => sql`update kit.intro_people set photo_url = '/fixtures/maya_builds.png', shown = (id = ${id.founder}), other = '{"needs":"marker words"}', logo = ${logo}, logo_type = 'image/png'`);
  await page.goto('/');
  await expect(page.locator('.wk'), 'not before the owner had a look').toHaveCount(0);
  const theLogo = async () => (await page.request.get(`/intro/logo/${id.founder}`)).status();
  expect(await theLogo()).toBe(404);
  await signIn(page, 'samokoro', '/admin');
  await button(page, 'Show them').click();
  await page.locator('.dsure').getByRole('button', { name: 'Show them' }).click();
  await expect(page.locator('.dtold')).toHaveText('They can be on the home page now.');
  expect(await theLogo()).toBe(200);
  await page.context().clearCookies();
  await page.goto('/');
  await expect(page.locator('.wk')).toHaveCount(1);
  await expect(page.locator('.wk')).toContainText('First name');
  await expect(page.locator('.wk')).toContainText('Startup founder, one.example');
  expect(await page.content()).not.toMatch(/marker words|Second name|founder\d/);
  await look(page, 'home-1');
  // A new photo from X, and they are gone until the owner looks again.
  await db((sql) => sql`update kit.intro_people set photo_url = '/fixtures/devtom.png' where id = ${id.founder}`);
  await page.goto('/');
  await expect(page.locator('.wk')).toHaveCount(0);
  expect(await theLogo()).toBe(404);
});

test('everything can be reached and pressed: 44 px, by keyboard, with less motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await pair({ x: true });
  await match(page);
  await be(page, id.founder, FOUNDER.email);
  for (const path of ['/intros', '/intros/needs', `/i/${await code()}`, '/intro?q=who', '/intro?q=reach']) {
    await page.goto(path);
    const small = await page.locator('main :is(a, button, input:not([type=checkbox], [type=hidden]))').evaluateAll((els) => els.map((e) => [e.textContent, Math.round(e.getBoundingClientRect().height)] as const).filter(([, h]) => h < 44));
    expect(small, path).toEqual([]);
  }
  await page.goto('/intro');
  await page.locator('.itile').first().focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.itile').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.istep')).toHaveCSS('animation-name', 'none');
});

test('another site can’t press a button here', async ({ page }) => {
  const id = await pair();
  await match(page);
  await be(page, id.person, PERSON.email);
  await page.goto(`/i/${await code()}`);
  const sent = page.waitForRequest((r) => r.method() === 'POST');
  await page.route(/\/i\//, (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
  await button(page, 'Not this time').click();
  const r = await sent;
  const headers = { 'next-action': r.headers()['next-action'], 'content-type': r.headers()['content-type'], origin: 'https://evil.example' };
  const res = await page.request.post(r.url(), { headers, data: r.postData()! });
  expect(res.status()).toBeGreaterThanOrEqual(400);
  expect(await stateOf()).toBe('asked');
});

test('the rest of the site knows: nav, sitemap, robots, the creators’ page, and no offer of calls', async ({ page }) => {
  await page.goto('/creators');
  for (const name of ['Intros', 'Creators', 'Docs', 'Sign in']) await expect(page.locator('nav').getByRole('link', { name, exact: true })).toBeVisible();
  const map = await (await page.request.get('/sitemap.xml')).text();
  for (const path of ['/intro<', '/creators/join<']) expect(map).toContain(path);
  expect(map).not.toContain('/people<');
  expect(await (await page.request.get('/robots.txt')).text()).toContain('Disallow: /intros');
  await page.goto('/creators/join');
  await title(page, 'Get paid to post on X.');
  await page.goto('/people/welcome');
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/intro\/opengraph-image/);
  expect((await page.request.get('/intro/opengraph-image')).headers()['content-type']).toBe('image/png');
  await signIn(page, 'maya_builds', '/');
  await db((sql) => sql`update kit.creators set live = true, price_post = 100 where handle_lc = 'maya_builds'`);
  await page.goto('/home');
  expect(new URL(page.url()).pathname).toBe('/home');
  await expect(page.getByRole('link', { name: 'Your intros' })).toBeVisible();
  await expect(page.getByText('People can now pay to talk to you')).toHaveCount(0);
  // Home and Intros side by side read as the same thing twice: their picture opens their page, and the menu does on a phone.
  await page.goto('/');
  await expect(page.locator('nav .links a')).toHaveText(['Intros', 'Creators', 'Docs']);
  await expect(page.locator('nav .avlink')).toHaveAttribute('href', '/home');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.locator('.menusheet a')).toHaveText(['Intros', 'Your intros', 'Creators', 'Your creator page', 'Docs']);
  // Someone without a creator page is never sent to set prices.
  await db((sql) => sql`update kit.creators set live = false where handle_lc = 'maya_builds'`);
  await page.goto('/');
  await expect(page.locator('nav .avlink')).toHaveAttribute('href', '/intros');
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.locator('.menusheet a')).toHaveText(['Intros', 'Your intros', 'Creators', 'Docs']);
});

test('nobody can ask for a new call: not on a profile, not at its address, not by the request itself', async ({ page }) => {
  await signIn(page, 'maya_builds', '/');
  await db((sql) => sql`update kit.creators set live = true, call_on = true, call_price = 100, call_roles = '{founder}', call_for = '{advice}', call_not_for = '{}' where handle_lc = 'maya_builds'`);
  await page.goto('/@maya_builds');
  await expect(page.locator('main')).toContainText('Not taking calls right now');
  await look(page, 'profile-calls-off');
  expect(await page.content()).not.toMatch(/Ask for a call|Book a call|15 minute video call|maya_builds\/ask/);
  await page.goto('/@maya_builds/ask');
  expect(new URL(page.url()).pathname).toBe('/@maya_builds');
  // The page with the form can't be opened, so the action's id comes from what the server built for it.
  const built = JSON.parse(readFileSync('.next/dev/server/app/u/[handle]/ask/page/server-reference-manifest.json', 'utf8')) as { node: Record<string, { exportedName: string }> };
  const id = Object.entries(built.node).find(([, a]) => a.exportedName === 'askCallAction')![0];
  await signIn(page, 'devtom', '/');
  const res = await page.request.post('/@maya_builds', { headers: { 'next-action': id, 'content-type': 'text/plain;charset=UTF-8', origin: new URL(page.url()).origin }, data: JSON.stringify([{ handle: 'maya_builds', topic: 'advice', note: 'Would love 15 minutes.' }]) });
  expect(await res.text()).toContain('booked any more');
  expect((await db((sql) => sql`select 1 from kit.bookings`)).length).toBe(0);
});

/** A link of theirs (at: for one intro), and what this browser keeps of links. */
const linkOf = (personId: number, email: string, at?: string) => signLink({ kind: at ? 'intro' : 'person', personId, email, code: at });
const linkCookie = async (page: Page) => (await page.context().cookies()).find((c) => c.name === 'kit_intro')?.value;

test('a link for someone else changes nothing until they press Continue', async ({ page }) => {
  const id = await pair();
  await match(page);
  const at = await code();
  const theirs = linkOf(id.person, PERSON.email, at);
  await be(page, id.founder, FOUNDER.email);
  const mine = await linkCookie(page);

  const res = await page.request.get(`/intro/open?l=${theirs}`, { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()['set-cookie']).toBeUndefined();
  await page.goto(`/intro/open?l=${theirs}`);
  await title(page, 'This link is for Second name.');
  await expect(page.getByText('You’re here as First name.')).toBeVisible();
  await expect.poll(() => new URL(page.url()).search).toBe('');
  expect(await linkCookie(page)).toBe(mine);

  await link(page, 'Stay as First name').click();
  await title(page, 'Your intros');
  await expect(page.getByText('Here as First name')).toBeVisible();
  expect(await linkCookie(page)).toBe(mine);

  await page.goto(`/intro/open?l=${theirs}`);
  await button(page, 'Continue as Second name').click();
  await title(page, 'Want to meet First name?');
  await expect(page.getByText('Here as Second name')).toBeVisible();
  expect((await page.context().cookies()).filter((c) => c.name.startsWith('kit_intro')).map((c) => c.value)).toEqual([theirs]);
  expect(await stateOf()).toBe('asked');
});

test('the same over an X session with its own row; the same person, or an account we don’t know, goes straight on', async ({ page }) => {
  const id = await pair({ x: true });
  await signIn(page, 'maya_builds', '/intros');
  await page.goto(`/intro/open?l=${linkOf(id.person, PERSON.email)}`);
  await title(page, 'This link is for Second name.');
  expect(await linkCookie(page)).toBeUndefined();
  await page.goto(`/intro/open?l=${linkOf(id.founder, FOUNDER.email)}`);
  await title(page, 'Your intros');
  await expect(page.getByText('Here as First name')).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, 'ravi_ai', '/intros');
  await page.goto(`/intro/open?l=${linkOf(id.person, PERSON.email)}`);
  await title(page, 'Your intros');
  await expect(page.getByText('Here as Second name')).toBeVisible();
});

test('another site can’t press Continue', async ({ page }) => {
  const id = await pair();
  await be(page, id.founder, FOUNDER.email);
  const mine = await linkCookie(page);
  const theirs = linkOf(id.person, PERSON.email);
  const html = await raw(page, `/intro/switch?l=${theirs}`);
  // Its own form, not that of "Not you?" above it.
  const action = [...html.matchAll(/name="(\$ACTION_ID_[^"]+)"/g)].at(-1)![1];
  const press = (origin: string) => page.request.post(`/intro/switch?l=${theirs}`, { headers: { origin }, multipart: { [action]: '', l: theirs, say: '' }, maxRedirects: 0 });
  await press('https://evil.example').catch(() => null);
  expect(await linkCookie(page)).toBe(mine);
  await press(new URL(page.url()).origin);
  expect(await linkCookie(page)).toBe(theirs);
});

test('whose page it is shows on the pay screen without scrolling, and "Not you?" ends it', async ({ page }) => {
  const id = await pair();
  await match(page);
  const at = await code();
  await db((sql) => sql`update kit.intros set state = 'yes', kind = 'developers', team = 'small', timing = 'month', answered_at = now() where code = ${at}`);
  for (const size of [{ width: 1280, height: 720 }, { width: 1145, height: 700 }, { width: 390, height: 664 }]) {
    await page.setViewportSize(size);
    await page.context().clearCookies();
    await page.goto(`/intro/open?l=${linkOf(id.founder, FOUNDER.email, at)}`);
    await expect(button(page, 'Meet them for $400')).toBeVisible();
    await expect(page.getByText('Here as First name')).toBeInViewport({ ratio: 1 });
    await expect(button(page, 'Not you?')).toBeInViewport({ ratio: 1 });
    expect(await page.content()).not.toContain('Second name');
  }
  await button(page, 'Not you?').click();
  await expect(page.locator('nav').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await linkCookie(page)).toBeUndefined();
});

test('signing in with X ends an opened link and a waiting code; signing out does too', async ({ page }) => {
  const id = await pair({ x: true });
  await be(page, id.person, PERSON.email);
  const waiting = signLink({ kind: 'waiting', personId: id.person, email: PERSON.email });
  await page.context().addCookies([{ name: 'kit_intro_waiting', value: waiting, url: page.url() }]);
  await page.goto('/x/test-signin?handle=maya_builds&next=/intros');
  await expect(page.getByText('You’re First name')).toBeVisible();
  const left = async () => (await page.context().cookies()).filter((c) => c.name.startsWith('kit_intro')).map((c) => c.name);
  expect(await left()).toEqual([]);
  await be(page, id.person, PERSON.email);
  await page.context().addCookies([{ name: 'kit_intro_waiting', value: waiting, url: page.url() }]);
  await button(page, 'Sign out').click();
  await expect(page.locator('nav').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await left()).toEqual([]);
});
