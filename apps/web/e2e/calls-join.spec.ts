import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { seed } from './helpers/seed';
import { db, signIn } from './helpers/booking';
import { look, SHOTS } from './helpers/look';

// v8.0 Task 4: joining for calls, /home, and /@handle in every state. Screenshots only when KIT_SHOTS names a folder.
const MARK = 'private-marker-4711';

test.beforeEach(async () => {
  await seed(false);
});

const pill = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name });
const creator = (handle = 'maya_builds') => db(async (sql) => (await sql`select * from kit.creators where handle_lc = ${handle}`)[0]);

/** Signed in as `handle`, live for calls (and posts, when given), straight in the database. */
async function withCalls(page: Page, o: { handle?: string; on?: boolean; posts?: boolean; next?: string } = {}) {
  const handle = o.handle ?? 'maya_builds';
  await signIn(page, handle, '/docs');
  await db((sql) => sql`
    update kit.creators set live = true, call_on = ${o.on ?? true}, call_price = 200, call_roles = '{founder}', call_for = '{pitch,feedback}', call_not_for = '{fundraising,agency}',
      call_link = ${`https://cal.com/${MARK}`}, formats_on = ${o.posts ? ['post', 'video'] : []}, price_post = ${o.posts ? 60 : null}, price_video = ${o.posts ? 100 : null}
    where handle_lc = ${handle}`);
  if (o.posts) {
    await db((sql) => sql`insert into kit.x_profiles (x_user_id, handle_lc, typical_reach, engagement, followers, reach_p90, topics, fetched_at)
      values (${`fx-${handle}`}, ${handle}, 38200, 0.0312, 400000, 39000, '{AI}', now()) on conflict (x_user_id) do nothing`);
  }
  if (o.next) await page.goto(o.next);
}

test('signed out, /calls/start and /calls/live go to X sign-in', async ({ page }) => {
  for (const path of ['/calls/start', '/calls/live']) {
    const res = await page.request.get(path, { maxRedirects: 0 });
    expect(res.status()).toBeGreaterThanOrEqual(300);
    expect(res.headers()['location']).toContain(`/x/start?next=${path}`);
  }
});

test('four steps of taps, then live with a link to share and an email; no post format goes on', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page, 'maya_builds', '/calls/start');
  await expect(heading(page, 'I am a…')).toBeVisible();
  await expect(page.getByText('Step 1 of 4')).toBeAttached();
  // Nothing is picked for them.
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveCount(0);
  await expect(pill(page, 'Next')).toBeDisabled();
  await pill(page, 'Founder').click();
  await pill(page, 'Creator').click();
  await look(page, '01-start-role');
  // Up to two: a third takes the place of the first.
  await pill(page, 'Engineer').click();
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveText(['Engineer', 'Creator']);
  await pill(page, 'Next').click();

  await expect(heading(page, 'Book me for…')).toBeFocused();
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveCount(0);
  await expect(pill(page, 'Next')).toBeDisabled();
  await pill(page, 'Pitch me your product').click();
  await look(page, '02-start-for');
  await pill(page, 'Next').click();

  await expect(heading(page, 'Not for…')).toBeVisible();
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveCount(0);
  await look(page, '03-start-not-for');
  await pill(page, 'Next').click();

  await expect(heading(page, '15 minutes with me costs…')).toBeVisible();
  await expect(page.locator('.kpill')).toHaveText(['$50', '$100', '$200', '$350', '$500', 'Other']);
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveCount(0);
  await expect(pill(page, 'Go live')).toBeDisabled();
  await look(page, '04-start-price');
  await pill(page, '$200').click();
  await pill(page, 'Go live').click();

  await expect(page).toHaveURL(/\/calls\/live$/);
  await expect(heading(page, "You're live")).toBeVisible();
  await expect(page.locator('.kshare')).toContainText('/@maya_builds');
  await look(page, '05-live');
  await pill(page, 'Copy link').click();
  await expect(pill(page, 'Copied')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/@maya_builds$/);
  await page.getByLabel('Your email').fill('maya@');
  await pill(page, 'Done').click();
  await expect(page.getByText("That isn't an email address.")).toBeVisible();
  await page.getByLabel('Your email').fill('maya@example.com');
  await pill(page, 'Done').click();
  await expect(page).toHaveURL(/\/home$/);

  const c = await creator();
  expect([c.live, c.call_on, c.call_price, c.call_roles, c.call_for, c.call_not_for, c.formats_on, c.email]).toEqual([true, true, 200, ['engineer', 'creator'], ['pitch'], [], [], 'maya@example.com']);

  // Back from here, or the invite link again, never shows an empty form.
  await page.goto('/calls/start');
  await expect(page).toHaveURL(/\/home#calls$/);
});

test('back, refresh and a second visit keep the picks; a step out of reach goes to the first open one', async ({ page }) => {
  await signIn(page, 'maya_builds', '/calls/start?step=4');
  await expect(heading(page, 'I am a…')).toBeVisible();
  await expect(page).toHaveURL(/\/calls\/start$/);
  await pill(page, 'Investor').click();
  await pill(page, 'Next').click();
  await pill(page, 'Get feedback').click();
  await pill(page, 'Next').click();
  // An investor starts with Fundraising in Not for.
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveText(['Fundraising']);
  await page.reload();
  await expect(heading(page, 'Not for…')).toBeVisible();
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveText(['Fundraising']);
  // Theirs to take off, and it stays off.
  await pill(page, 'Fundraising').click();
  // Our Back is the browser's back.
  await pill(page, 'Back').click();
  await expect(heading(page, 'Book me for…')).toBeVisible();
  await expect(pill(page, 'Get feedback')).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(heading(page, 'I am a…')).toBeVisible();
  await page.goForward();
  await expect(heading(page, 'Book me for…')).toBeVisible();
  await pill(page, 'Next').click();
  await expect(heading(page, 'Not for…')).toBeVisible();
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveCount(0);
  // Another day.
  await page.goto('/docs');
  await page.goto('/calls/start');
  await expect(pill(page, 'Investor')).toHaveAttribute('aria-pressed', 'true');
  // Someone else on this computer starts empty.
  await signIn(page, 'devtom', '/calls/start');
  await expect(heading(page, 'I am a…')).toBeVisible();
  await expect(page.locator('.kpill[aria-pressed=true]')).toHaveCount(0);
});

test('quick back, forward, Next never sticks or reloads, and Back past the first step leaves', async ({ page }) => {
  await signIn(page, 'maya_builds', '/docs');
  await page.goto('/calls/start');
  await pill(page, 'Founder').click();
  await pill(page, 'Next').click();
  await pill(page, 'Hiring').click();
  await pill(page, 'Next').click();
  await expect(heading(page, 'Not for…')).toBeVisible();
  // A refresh first: the router then knows this step only.
  await page.reload();
  await expect(heading(page, 'Not for…')).toBeVisible();
  await page.evaluate(() => ((window as unknown as { same: boolean }).same = true));
  for (let i = 0; i < 6; i++) {
    await pill(page, 'Back').click();
    await expect(heading(page, 'Book me for…')).toBeVisible();
    await page.goBack();
    await expect(heading(page, 'I am a…')).toBeVisible();
    await page.goForward();
    await expect(heading(page, 'Book me for…')).toBeVisible();
    await pill(page, 'Next').click();
    await expect(heading(page, 'Not for…')).toBeVisible();
    await expect(page).toHaveURL(/step=3$/);
  }
  expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
  // Away by a link, and back to the same step.
  await page.getByRole('link', { name: 'EarnKit home' }).click();
  await expect(page).toHaveURL(/\d\/$/);
  await page.goBack();
  await expect(heading(page, 'Not for…')).toBeVisible();
  // Forward and at once back, before the other page is drawn: still here.
  await page.evaluate(() => new Promise<void>((done) => {
    window.addEventListener('popstate', () => (window.addEventListener('popstate', () => done(), { once: true }), window.history.back()), { once: true });
    window.history.forward();
  }));
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/step=3$/);
  await expect(heading(page, 'Not for…')).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(heading(page, 'I am a…')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/docs$/);
});

test('Other opens an empty field; a price out of range is said plainly and nothing is saved', async ({ page }) => {
  await signIn(page, 'maya_builds', '/calls/start');
  await pill(page, 'Founder').click();
  await pill(page, 'Next').click();
  await pill(page, 'Hiring').click();
  await pill(page, 'Next').click();
  await pill(page, 'Next').click();
  await pill(page, 'Other').click();
  const own = page.getByRole('textbox', { name: 'Your price in dollars' });
  await expect(own).toBeFocused();
  await expect(own).toHaveValue('');
  await expect(pill(page, 'Go live')).toBeDisabled();
  await own.fill('$20');
  await expect(own).toHaveValue('20');
  await own.press('Enter');
  await expect(page.locator('main').getByRole('alert')).toHaveText('Set a price from $50 to $100,000, in whole dollars.');
  expect((await creator()).live).toBe(false);
  await own.fill('275');
  await expect(page.locator('main').getByRole('alert')).toHaveText('');
  await look(page, '06-start-price-other');
  await page.reload();
  await expect(own).toHaveValue('275');
  await own.press('Enter');
  await expect(page).toHaveURL(/\/calls\/live$/);
  expect((await creator()).call_price).toBe(275);
  // Done with no email is fine.
  await pill(page, 'Done').click();
  await expect(page).toHaveURL(/\/home$/);
});

test('Back after going live lands on /home, not in the steps again', async ({ page }) => {
  await signIn(page, 'maya_builds', '/calls/start');
  await pill(page, 'Founder').click();
  await pill(page, 'Next').click();
  await pill(page, 'Hiring').click();
  await pill(page, 'Next').click();
  await pill(page, 'Next').click();
  await pill(page, '$50').click();
  await pill(page, 'Go live').click();
  await expect(page).toHaveURL(/\/calls\/live$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/home#calls$/);
});

test('a session that ran out on the last step goes to sign-in and comes back to it, picks kept', async ({ page, context }) => {
  await signIn(page, 'maya_builds', '/calls/start');
  await pill(page, 'Founder').click();
  await pill(page, 'Next').click();
  await pill(page, 'Hiring').click();
  await pill(page, 'Next').click();
  await pill(page, 'Next').click();
  await pill(page, '$50').click();
  await context.clearCookies();
  const asked = page.waitForRequest((r) => new URL(r.url()).pathname === '/x/start');
  await pill(page, 'Go live').click();
  const next = new URL((await asked).url()).searchParams.get('next')!;
  expect(next).toBe('/calls/start?step=4');
  await page.waitForLoadState();
  await signIn(page, 'maya_builds', next);
  await expect(heading(page, '15 minutes with me costs…')).toBeVisible();
  await expect(pill(page, '$50')).toHaveAttribute('aria-pressed', 'true');
});

test('the four steps work with a keyboard alone', async ({ page }) => {
  await signIn(page, 'maya_builds', '/calls/start');
  await expect(heading(page, 'I am a…')).toBeVisible();
  const tabTo = async (name: string) => {
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Tab');
      if ((await page.evaluate(() => document.activeElement?.textContent)) === name) return;
    }
    throw new Error(`Tab never reached ${name}`);
  };
  for (const name of ['Founder', 'Ask for advice', null, '$100']) {
    if (name) {
      await tabTo(name);
      expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe('solid');
      await page.keyboard.press('Space');
    }
    await tabTo(name === '$100' ? 'Go live' : 'Next');
    await page.keyboard.press('Enter');
    if (name !== '$100') await expect(page.locator('h1')).toBeFocused();
  }
  await expect(page).toHaveURL(/\/calls\/live$/);
  expect((await creator()).call_for).toEqual(['advice']);
});

test('reduced motion: a new step does not move', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, 'maya_builds', '/calls/start');
  await expect(page.locator('.kstep')).toHaveCSS('animation-name', 'none');
});

test('/home: turn calls off and on, edit them, and add the booking link', async ({ page }) => {
  await withCalls(page);
  await db((sql) => sql`update kit.creators set call_link = null where handle_lc = 'maya_builds'`);
  await page.goto('/home');
  const calls = page.getByRole('region', { name: 'Your calls' });
  await expect(calls).toContainText('$200');
  await expect(calls).toContainText('Pitch me your product, Get feedback');
  // Calls only: none of the post settings, and one quiet way to add posts.
  for (const name of ['Your prices', 'Formats', /^Topics/, /^I don't do/]) await expect(page.getByRole('heading', { name })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Get paid for posts too/ })).toHaveAttribute('href', '/claim');
  await look(page, '10-home-calls-only');

  await calls.getByRole('switch', { name: 'Taking calls' }).click();
  await expect(calls.getByRole('status')).toHaveText("Your page says you're not taking calls right now.");
  await expect.poll(async () => (await creator()).call_on).toBe(false);
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expect(calls.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  await look(page, '11-home-calls-off');
  await calls.getByRole('switch').click();
  await expect.poll(async () => (await creator()).call_on).toBe(true);

  await calls.getByRole('button', { name: 'Edit calls' }).click();
  await look(page, '12-home-edit');
  await calls.getByRole('group', { name: 'I am a' }).getByRole('button', { name: 'Founder' }).click();
  await calls.getByRole('button', { name: 'Save calls' }).click();
  await expect(calls.getByRole('alert').filter({ hasText: 'Pick one or two that fit you.' })).toBeVisible();
  await calls.getByRole('group', { name: 'I am a' }).getByRole('button', { name: 'Operator' }).click();
  await calls.getByRole('group', { name: '15 minutes with me costs' }).getByRole('button', { name: '$350' }).click();
  await calls.getByRole('button', { name: 'Save calls' }).click();
  await expect(calls).toContainText('$350');
  await expect(calls).toContainText('Operator');
  await expect(calls.getByRole('button', { name: 'Edit calls' })).toBeFocused();

  await calls.getByRole('button', { name: 'Add booking link' }).click();
  const link = calls.getByRole('textbox', { name: 'Your booking link' });
  await expect(link).toBeFocused();
  await link.fill('https://calendly.com.evil.example/maya');
  await calls.getByRole('button', { name: 'Save booking link' }).click();
  await expect(calls.getByText('Use an https link to your page on Calendly, Cal.com, Google Calendar, SavvyCal or TidyCal.')).toBeVisible();
  await look(page, '13-home-link');
  await link.fill('calendly.com/maya/15min');
  await calls.getByRole('button', { name: 'Save booking link' }).click();
  await expect(calls).toContainText('calendly.com/maya/15min');
  await expect(calls.getByRole('button', { name: 'Change booking link' })).toBeFocused();
  const c = await creator();
  expect([c.call_price, c.call_roles, c.call_link]).toEqual([350, ['operator'], 'https://calendly.com/maya/15min']);
});

test('someone who only takes calls adds posts from /home, and keeps the calls', async ({ page }) => {
  await withCalls(page, { next: '/home' });
  await page.getByRole('link', { name: /Get paid for posts too/ }).click();
  await expect(page.getByRole('heading', { name: 'Set your prices' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('60');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await pill(page, 'Add to my page').click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole('heading', { name: 'Your post prices' })).toBeVisible();
  const c = await creator();
  expect([c.formats_on, c.price_post, c.call_on, c.call_price]).toEqual([['post'], 60, true, 200]);
});

test('a post creator sees one card on /home, and nothing of theirs changes until they add calls', async ({ page }) => {
  await signIn(page, 'maya_builds', '/docs');
  await db((sql) => sql`update kit.creators set live = true, price_post = 60, price_video = 100, formats_on = '{post,video}' where handle_lc = 'maya_builds'`);
  const before = await creator();
  await page.goto('/home');
  await expect(page.getByRole('heading', { name: 'People can now pay to talk to you' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your prices' })).toBeVisible();
  await look(page, '14-home-posts-only');
  await page.getByRole('link', { name: 'Add a call price' }).click();
  await pill(page, 'Creator').click();
  await pill(page, 'Next').click();
  await pill(page, 'Get feedback').click();
  await pill(page, 'Next').click();
  await pill(page, 'Next').click();
  await pill(page, '$100').click();
  // Three steps in, still nothing saved.
  expect(await creator()).toEqual(before);
  await pill(page, 'Add to my page').click();
  await expect(page).toHaveURL(/\/calls\/live$/);
  const c = await creator();
  expect([c.formats_on, c.price_post, c.price_video, c.call_on, c.call_price]).toEqual([['post', 'video'], 60, 100, true, 100]);
  await page.goto('/home');
  await expect(page.getByRole('heading', { name: 'People can now pay to talk to you' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Your post prices' })).toBeVisible();
  await look(page, '15-home-calls-and-posts');
});

test('/@handle with calls on: the price, what for, the ask, and a preview with no word of posts', async ({ page, context }) => {
  await withCalls(page, { handle: 'devtom' });
  await context.clearCookies();
  await page.goto('/@devtom');
  await expect(heading(page, /^Tom Reyes/)).toBeVisible();
  await expect(page.getByRole('img', { name: 'Verified on X' })).toBeVisible();
  await expect(page.locator('.kroles')).toHaveText('Founder');
  await expect(page.locator('.kstat')).toContainText('10.5k');
  await expect(page.locator('.kbook')).toContainText('$200');
  await expect(page.getByText('for a 15 minute video call')).toBeVisible();
  await expect(page.getByText('Free to ask. Pay if Tom says yes.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ask for a call' })).toHaveAttribute('href', '/@devtom/ask');
  await expect(page.locator('.kabout .oft')).toHaveText(['Pitch me your product', 'Get feedback']);
  await expect(page.locator('.kabout .ktag')).toHaveText(['Fundraising', 'Agency services']);
  await expect(page.locator('main')).not.toContainText(/paid posts/i);
  await look(page, '20-page-calls');

  const meta = async (sel: string) => (await page.locator(sel).first().getAttribute('content'))!;
  for (const sel of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) expect(await meta(sel)).toBe('Ask Tom Reyes for a 15 minute video call. Free to ask. Pay if they say yes.');
  expect(await meta('meta[property="og:image:alt"]')).toBe('Book a call with @devtom on EarnKit');
  const card = await page.request.get(new URL(await meta('meta[property="og:image"]')).pathname + '?calls');
  expect(card.headers()['content-type']).toContain('image/png');
  if (SHOTS) (await import('node:fs')).writeFileSync(join(SHOTS, '30-card-calls.png'), await card.body());
  const lds = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t));
  expect(lds.find((l) => l['@type'] === 'ProfilePage').mainEntity.makesOffer).toMatchObject([{ name: 'Call', price: 200 }]);
});

test('/@handle with posts and calls: posts lead, and a call is the last row of the same list', async ({ page, context }) => {
  await withCalls(page, { posts: true });
  await page.goto('/@maya_builds');
  await expect(page.getByRole('button', { name: 'Copy my link' })).toBeVisible();
  await context.clearCookies();
  await page.goto('/@maya_builds');
  await expect(page.getByRole('button', { name: 'Copy my link' })).toHaveCount(0);
  await expect(page.locator('.cpstats')).toContainText('38.2k');
  await expect(page.locator('.offers .ofp').first()).toHaveText('$60');
  await expect(page.locator('.offers .ofp').last()).toHaveText('$200');
  await expect(page.getByRole('link', { name: 'Ask for a call' })).toHaveAttribute('href', '/@maya_builds/ask');
  await expect(page.locator('.kbook')).toHaveCount(0);
  await expect(page.getByText('Calls are for: pitch me your product, get feedback')).toBeVisible();
  await look(page, '21-page-posts-and-calls');
  expect(await page.locator('meta[name="description"]').getAttribute('content')).toMatch(/post/i);
  expect(await page.locator('meta[property="og:image:alt"]').first().getAttribute('content')).toMatch(/paid posts/i);
  await page.getByRole('link', { name: 'Book', exact: true }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('/@handle with calls off: the page stays up and says so; with posts it is the posts page', async ({ page, context }) => {
  await withCalls(page, { on: false });
  await page.goto('/@maya_builds');
  await expect(page.getByRole('link', { name: 'Change it' })).toHaveAttribute('href', '/home#calls');
  await context.clearCookies();
  expect((await page.goto('/@maya_builds'))?.status()).toBe(200);
  await expect(page.getByText('Not taking calls right now')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ask for a call' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('$');
  expect(await page.locator('meta[name="description"]').getAttribute('content')).toBe("Maya Chen isn't taking calls right now.");
  await look(page, '23-page-calls-off');

  await db((sql) => sql`update kit.creators set formats_on = '{post}', price_post = 60 where handle_lc = 'maya_builds'`);
  await page.goto('/@maya_builds');
  await expect(page.locator('.offers .ofp')).toHaveText(['$60']);
  await expect(page.getByText('Not taking calls right now.')).toBeVisible();
  await look(page, '24-page-posts-calls-off');
});

test('/@handle with posts only is the page it was: no calls anywhere', async ({ page }) => {
  await seed(true);
  await page.goto('/@maya_builds');
  await expect(page.locator('main')).not.toContainText(/\bcalls?\b/i);
  await expect(page.getByRole('link', { name: 'Book', exact: true })).toHaveCount(3);
  expect(new URL((await page.locator('meta[property="og:image"]').first().getAttribute('content'))!).search).toBe('');
  await look(page, '25-page-posts-only');
});

test('your own page has your link to copy, and who may ask is said', async ({ page }) => {
  await withCalls(page);
  await db((sql) => sql`update kit.creators set request_rule = 'min_followers', request_min_followers = 1000 where handle_lc = 'maya_builds'`);
  await page.goto('/@maya_builds');
  await expect(pill(page, 'Copy my link')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ask for a call' })).toHaveCount(0);
  await expect(page.getByText('Open to X accounts with 1,000+ followers.')).toBeVisible();
  await look(page, '26-page-own');
});

test('the booking link is on nobody else\'s page: not in the html, the data behind it or the preview', async ({ page }) => {
  await withCalls(page, { posts: true, next: '/home' });
  expect(await page.content(), 'its owner has it on /home').toContain(MARK);
  for (const path of ['/@maya_builds', '/calls/live', '/live']) expect(await (await page.request.get(path)).text(), `${path}, signed in as the owner`).not.toContain(MARK);
  await signIn(page, 'devtom', '/docs');
  const bare = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin });
  for (const [who, req] of [['a stranger', page.request], ['signed out', bare.request]] as const) {
    for (const path of ['/@maya_builds', '/@maya_builds?book=post', '/creators', '/api/creators', '/sitemap.xml', '/u/maya_builds/opengraph-image']) {
      for (const headers of [{}, { RSC: '1' }] as Record<string, string>[]) {
        const body = (await (await req.get(path, { headers })).body()).toString('latin1');
        expect(body.length, path).toBeGreaterThan(0);
        expect(body, `${path} for ${who}`).not.toContain(MARK);
      }
    }
  }
  await bare.close();
});

test('long names, a long handle and the highest price still fit at 390', async ({ page, context }) => {
  await withCalls(page);
  await db((sql) => sql`
    update kit.creators set name = 'Wilhelmina Featherstonehaugh-Cholmondeley', handle = 'abcdefghijklmno', handle_lc = 'abcdefghijklmno', call_price = 100000,
      bio = 'https://averyveryverylongaddress.example.com/with/a/long/path/that/never/breaks', call_roles = '{operator,engineer}',
      call_for = '{pitch,feedback,advice,hiring,partnerships}', call_not_for = '{fundraising,jobs,agency,tokens,intros}' where handle_lc = 'maya_builds'`);
  for (const [path, name] of [['/calls/live', '40-long-live'], ['/home', '41-long-home']] as const) {
    await page.goto(path);
    await look(page, name);
  }
  await context.clearCookies();
  await page.goto('/@abcdefghijklmno');
  await look(page, '42-long-page');
});

test('someone live for calls only cannot start posts by sending the /home actions themselves', async ({ page, context }) => {
  // The real requests, taken from a post creator's own page.
  const sent: { headers: Record<string, string>; body: string }[] = [];
  page.on('request', (r) => {
    const id = r.headers()['next-action'];
    if (r.method() === 'POST' && id) sent.push({ headers: { 'next-action': id, 'content-type': r.headers()['content-type'], accept: 'text/x-component' }, body: r.postData() ?? '' });
  });
  await signIn(page, 'devtom', '/claim');
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('180');
  await page.getByRole('textbox', { name: 'Video price' }).fill('540');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  await page.goto('/home');
  sent.length = 0;
  await page.getByRole('button', { name: 'Video', exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  await page.getByRole('button', { name: 'Edit prices' }).click();
  await page.getByRole('button', { name: 'Raise Post price' }).click();
  await page.getByRole('button', { name: 'Save prices' }).click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(page.getByText('Post $190')).toBeVisible();

  await context.clearCookies();
  await signIn(page, 'maya_builds', '/privacy');
  await db((sql) => sql`update kit.creators set live = true, call_on = true, call_price = 200, call_roles = '{founder}', call_for = '{pitch}', call_not_for = '{}', formats_on = '{}', price_post = 90 where handle_lc = 'maya_builds'`);
  for (const { headers, body } of sent) {
    const res = await page.request.post('/home', { headers: { ...headers, origin: new URL(page.url()).origin }, data: body });
    expect(res.status()).toBe(200);
    // Refused by the rule, not by the session or a request that never reached the action.
    expect(await res.text()).toContain('Add posts from your page first.');
  }
  const row = await db(async (sql) => (await sql`select formats_on, price_post from kit.creators where handle_lc = 'maya_builds'`)[0]);
  expect({ ...row }).toEqual({ formats_on: [], price_post: 90 });
});

test('an email typed on /calls/live before the page is interactive is saved', async ({ page }) => {
  await withCalls(page);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/calls/live', { waitUntil: 'commit' });
  const email = page.getByRole('textbox', { name: 'Your email' });
  await email.fill('maya@example.com');
  const taken = () => email.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps')));
  expect(await taken()).toBe(false);
  release();
  await expect.poll(taken).toBe(true);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect((await creator()).email).toBe('maya@example.com');
});
