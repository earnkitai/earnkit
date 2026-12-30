import { createHash } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { db, signIn } from '../helpers/booking';
import { look } from '../helpers/look';
import { answer, be, button, clean, code, FOUNDER, link, match, pair, PERSON, raw, reach, signLink, stateOf, title, xIs } from './helpers';

// What one browser keeps and forgets, what it does with quick taps and mistakes, and words that are too long for their place.

test.beforeEach(clean);

const ours = async (page: Page) => (await page.context().cookies()).filter((c) => c.name.startsWith('kit_intro')).map((c) => c.name).sort();
const draft = (page: Page) => page.evaluate(() => localStorage.getItem('kit_intro_draft'));
/** An intro that waits for the founder's payment, with one more person of our own. */
async function waitingToPay(founder: number, at: string) {
  await db(async (sql) => {
    const [p] = await sql`insert into kit.intro_people (name, kind, meets, builds, needs, other, site, email) values (${`Name of ${at}`}, 'developers', '{shops}', 'devtools', '{security}', '{}', ${`https://${at}.example`}, ${`${at}@two.example`}) returning id`;
    await sql`insert into kit.intros (code, founder_id, person_id, state, need, kind, team, timing, price_cents, asked_at, answered_at) values (${at}, ${founder}, ${p.id}, 'yes', 'security', 'developers', 'small', 'month', 40000, now(), now())`;
  });
}
const introLink = (founder: number, at: string) => `/intro/open?l=${signLink({ kind: 'intro', personId: founder, email: FOUNDER.email, code: at })}`;
const [A, B] = ['aaaaaaaaaa', 'bbbbbbbbbb'];

test('two intros open in one browser: paying for the first after opening the second shows who it is', async ({ page }) => {
  const { founder } = await pair();
  await waitingToPay(founder, A);
  await waitingToPay(founder, B);
  await page.goto(introLink(founder, A));
  await button(page, 'Meet them for $400').click();
  await expect(page.getByText('TEST PAGE')).toBeVisible();
  const other = await page.context().newPage();
  await other.goto(introLink(founder, B));
  await title(other, 'They’d like to meet you.');
  await button(page, 'Pay').click();
  await title(page, `Meet Name of ${A}.`);
  // Both are in their list, and nothing of anybody else's.
  await page.goto('/intros');
  await expect(page.locator('.irow')).toHaveCount(2);
  await button(page, 'Not you?').click();
  await expect(page.locator('nav').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await ours(page)).toEqual([]);
});

test('the links of one person go when another person’s takes over, and there are never more than twenty', async ({ page }) => {
  const { founder, person } = await pair();
  await waitingToPay(founder, A);
  for (let i = 0; i < 22; i++) await page.request.get(introLink(founder, `ccccccccc${String.fromCharCode(97 + i)}`), { maxRedirects: 0 });
  await page.request.get(introLink(founder, A), { maxRedirects: 0 });
  const kept = await ours(page);
  expect(kept).toHaveLength(20);
  expect(kept).toContain(`kit_intro_at_${A}`);
  expect(kept).not.toContain('kit_intro_at_ccccccccca');
  await page.goto(`/intro/open?l=${signLink({ kind: 'person', personId: person, email: PERSON.email })}`);
  await button(page, 'Continue as Second name').click();
  await title(page, 'Your intros');
  expect(await ours(page)).toEqual(['kit_intro']);
});

test('back from Stripe with no cookies left: it is counted, and the page says what to do and nothing else', async ({ page }) => {
  const { founder } = await pair();
  await waitingToPay(founder, A);
  await page.goto(introLink(founder, A));
  await button(page, 'Meet them for $400').click();
  await expect(page.getByText('TEST PAGE')).toBeVisible();
  await page.context().clearCookies();
  await button(page, 'Pay').click();
  await title(page, 'We’re checking your payment.');
  await expect(page.getByText('open our newest email')).toBeVisible();
  await expect.poll(stateOf).toBe('paid');
  // The same for a code that never was: only the code itself differs.
  const said = async (at: string) => (await page.request.get(`/i/${at}?paid=1`)).status() + (await page.locator('main').innerText());
  const known = await said(A);
  await page.goto(`/i/${B}?paid=1`);
  await title(page, 'We’re checking your payment.');
  expect(await said(B)).toBe(known);
  expect(await raw(page, `/i/${A}?paid=1`)).not.toMatch(new RegExp(`Name of|${A}\\.example|Developer`));
  // Without it, a stranger sees what a stranger sees.
  expect((await page.goto(`/i/${A}`))!.status()).toBe(404);
  await page.goto(introLink(founder, A));
  await title(page, `Meet Name of ${A}.`);
});

test('the forms work before scripts load, and a link never leaves in a Referer', async ({ page, browser }) => {
  const id = await pair();
  const [mine, theirs] = [[id.founder, FOUNDER.email], [id.person, PERSON.email]].map(([personId, email]) => signLink({ kind: 'person', personId: personId as number, email: email as string }));
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const p = await plain.newPage();
  await p.goto(`/intro/open?l=${mine}`);
  await p.goto(`/intro/open?l=${theirs}`);
  await button(p, 'Continue as Second name').click();
  await expect(p.getByText('Here as Second name')).toBeVisible();
  await button(p, 'Not you?').click();
  await expect(p.getByText('Here as')).toHaveCount(0);
  expect(await ours(p)).toEqual([]);
  await plain.close();

  // The address keeps the link here, so that a picture from elsewhere is asked for while it is in it.
  await page.addInitScript(() => { history.replaceState = () => {}; });
  await page.goto(`/intro/open?l=${mine}`);
  await page.goto(`/intro/open?l=${theirs}`);
  expect(page.url()).toContain(theirs);
  const asked = page.waitForRequest('https://elsewhere.example/**');
  await page.route('https://elsewhere.example/**', (r) => r.abort());
  await page.evaluate(() => { new Image().src = 'https://elsewhere.example/a.png'; });
  expect((await (await asked).allHeaders()).referer).toBeUndefined();
  for (const path of ['/intros', '/intros/needs']) {
    await be(page, id.founder, FOUNDER.email);
    await page.goto(path);
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'same-origin');
  }
});

/** As a hand does it: the second one lands where the next screen already is. */
async function doubleTap(on: Locator) {
  await on.click({ trial: true });
  const b = (await on.boundingBox())!;
  const page = on.page();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(150);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}
test('a second quick tap does nothing on the screen that came', async ({ page }) => {
  await page.goto('/intro');
  await button(page, 'Developers').click();
  await button(page, 'Next').click();
  await title(page, 'Which one are you?');
  // On a tile, where the next question has one too.
  await doubleTap(button(page, 'Startup founder'));
  await title(page, 'What do you build?');
  await page.waitForTimeout(500);
  await title(page, 'What do you build?');
  await expect(page.locator('.itile[aria-pressed=true]')).toHaveCount(0);
  await button(page, 'Security').click();
  await title(page, 'Anything you need right now?');
  // On Back, which stays where it is.
  await doubleTap(button(page, 'Back'));
  await page.waitForTimeout(500);
  await title(page, 'What do you build?');
  // On the way from X to an email address.
  await button(page, 'Security').click();
  await button(page, 'Not right now').click();
  await expect(page.locator('.icard')).not.toHaveAttribute('data-hold');
  await button(page, 'Use email instead').click();
  await expect(page.locator('.icard')).toHaveAttribute('data-hold', '');
  await expect(page.locator('.icard')).not.toHaveAttribute('data-hold');
});

test('a link with answers changes nothing in another tab until something is pressed there', async ({ page }) => {
  await xIs(page.context(), 'maya_builds');
  await answer(page, FOUNDER);
  await title(page, 'Last step');
  const mine = await draft(page);
  const other = await page.context().newPage();
  await other.goto('/intro?meet=ai&you=shops&build=design');
  await title(other, 'Anything you need right now?');
  await other.reload();
  await title(other, 'Anything you need right now?');
  expect(await draft(page)).toBe(mine);
  // The first tab goes to X and back, and sends its own answers.
  await link(page, 'Continue with X').click();
  await page.getByLabel('Your website').fill(FOUNDER.site!);
  await page.getByLabel('Your email').fill(FOUNDER.email);
  await expect(page.locator('.itold')).toHaveCount(0);
  await button(page, 'Get an intro').click();
  await title(page, 'Check your email');
  const [row] = await db((sql) => sql`select kind, meets, builds from kit.intro_people`);
  expect({ ...row }).toEqual({ kind: 'founders', meets: ['developers'], builds: 'security' });
});

test('answers from a link are shown on the last step, also after X and a reload', async ({ page }) => {
  await xIs(page.context(), 'maya_builds');
  await page.goto('/intro?meet=ai&you=shops&build=design&need=security');
  await title(page, 'Last step');
  const told = page.locator('.itold');
  await expect(told).toContainText('AI teams');
  expect(await draft(page)).toBeNull();
  await link(page, 'Continue with X').click();
  await expect(page.getByLabel('Your website')).toBeVisible();
  await expect(told).toContainText('AI teams');
  await expect(told).toContainText('Online store');
  await look(page, 'link-after-x');
  await page.reload();
  await expect(told).toContainText('AI teams');
  await told.getByRole('button', { name: 'Change' }).click();
  await title(page, 'Who would you love to meet?');
  await expect(button(page, 'AI teams')).toHaveAttribute('aria-pressed', 'true');
});

test('answers that were not sent go with "Not you?", "Continue as", both ways to sign out, and the end of the form', async ({ page }) => {
  const id = await pair({ x: true });
  const typed = async () => {
    await page.goto('/intro?q=who');
    await button(page, 'AI teams').click();
    expect(await draft(page)).toContain('ai');
  };
  await be(page, id.founder, FOUNDER.email);
  await typed();
  await button(page, 'Not you?').click();
  await expect(page.locator('nav').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await draft(page)).toBeNull();

  await be(page, id.founder, FOUNDER.email);
  await typed();
  await page.goto(`/intro/open?l=${signLink({ kind: 'person', personId: id.person, email: PERSON.email })}`);
  await button(page, 'Continue as Second name').click();
  await title(page, 'Your intros');
  expect(await draft(page)).toBeNull();

  await db((sql) => sql`update kit.creators set live = true, price_post = 100 where handle_lc = 'maya_builds'`);
  for (const path of ['/intros', '/home']) {
    await signIn(page, 'maya_builds', '/');
    await db((sql) => sql`update kit.creators set live = true, price_post = 100 where handle_lc = 'maya_builds'`);
    await typed();
    await page.goto(path);
    await button(page, 'Sign out').click();
    await expect(page.locator('nav').getByRole('link', { name: 'Sign in' })).toBeVisible();
    expect(await draft(page), path).toBeNull();
  }

  await signIn(page, 'maya_builds', '/intro?q=reach');
  await page.getByLabel('Your website').fill('two.example');
  expect(await draft(page)).toContain('two.example');
  await button(page, 'Get an intro').click();
  await title(page, 'You’re in.');
  expect(await draft(page)).toBeNull();
});

test('long names, websites and addresses stay on the card', async ({ page }) => {
  const id = await pair();
  const long = { name: 'Wolfeschlegelsteinhausenbergerdorffwelchevoralternwarengewis', site: `https://${'averylongcompanyname'.repeat(3)}.${'another'.repeat(6)}.example`, email: `${'averylongaddress'.repeat(4)}@${'averylongcompanyname'.repeat(3)}.example` };
  for (const [who, x] of [[id.founder, ''], [id.person, 'X']] as const) await db((sql) => sql`update kit.intro_people set name = ${x + long.name.slice(x.length)}, site = ${long.site}, email = ${x.toLowerCase() + long.email} where id = ${who}`);
  await match(page);
  const at = await code();
  const fits = async (name: string) => {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator('.istep').evaluate((e) => Promise.all(e.getAnimations().map((x) => x.finished)));
      const out = await page.evaluate(() => {
        const card = document.querySelector('.icard')!.getBoundingClientRect();
        // By the words themselves, so that text running out of its box counts.
        return [...document.querySelectorAll('.icard *, .ihere *')].flatMap((e) => [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent!.trim()).flatMap((n) => {
          const r = document.createRange();
          r.selectNodeContents(n);
          const clipped = getComputedStyle(e).overflowX === 'hidden';
          return clipped || [...r.getClientRects()].every((b) => b.left >= card.left + 8 && b.right <= card.right - 8) ? [] : [n.textContent];
        }));
      });
      expect(out, `${name} ${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${name} ${width}`).toBeLessThanOrEqual(0);
    }
    await look(page, `long-${name}`);
  };
  await be(page, id.person, `x${long.email}`);
  await fits('list');
  await page.goto(`/i/${at}`);
  await fits('asked');
  await page.goto(`/intro/open?l=${signLink({ kind: 'person', personId: id.founder, email: long.email })}`);
  await title(page, /^This link is for/);
  await fits('switch');
  await db((sql) => sql`update kit.intros set state = 'paid', kind = 'developers', team = 'small', timing = 'month', answered_at = now(), paid_at = now(), payment_id = 'p', checkout_id = 'c', founder_address = ${'a'.repeat(22)}`);
  await be(page, id.founder, long.email);
  await page.goto(`/i/${at}`);
  await title(page, /^Meet X/);
  await fits('paid');
  await db((sql) => sql`update kit.intros set state = 'introduced', introduced_at = now()`);
  await page.goto(`/i/${at}?say=met`);
  await fits('how');
  await page.goto('/intros');
  await fits('founder-list');
});

test('what is wrong is right under its own box, which is marked and has the focus, from the top down', async ({ page }) => {
  await answer(page, FOUNDER);
  await button(page, 'Use email instead').click();
  for (const [label, says, fill] of [['Your name', 'Add your name.', 'First name'], ['Your website', 'Add your website, so they can see what you build.', 'one.example'], ['Your email', 'Add your email, so we can write.', '']] as const) {
    await button(page, 'Get an intro').click();
    const box = page.getByLabel(label);
    await expect(box).toBeFocused();
    await expect(box).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[aria-invalid=true]')).toHaveCount(1);
    await expect(box.locator('xpath=following-sibling::*[1]')).toHaveText(says);
    expect(await box.evaluate((e) => getComputedStyle(e).boxShadow)).toContain('rgb(255, 179, 168)');
    await look(page, `wrong-${label.split(' ')[1]}`);
    if (fill) await box.fill(fill);
  }
});

test('the booking link is marked for a bad link, and not for anything else', async ({ page }) => {
  const id = await pair();
  await match(page);
  await db((sql) => sql`update kit.intros set state = 'paid', kind = 'developers', team = 'small', timing = 'month', answered_at = now(), paid_at = now(), payment_id = 'p', checkout_id = 'c', founder_address = ${'a'.repeat(22)}`);
  await be(page, id.founder, FOUNDER.email);
  await page.goto(`/i/${await code()}`);
  const box = page.getByLabel('Your booking link');
  await box.fill('https://evil.example/x');
  await button(page, 'Introduce us').click();
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await box.fill('');
  // They stopped our emails: that is about their settings, not about this box.
  await db((sql) => sql`insert into kit.intro_addresses (address, stopped_at) values (${createHash('sha256').update(FOUNDER.email).digest('base64url').slice(0, 22)}, now())`);
  await button(page, 'Introduce us').click();
  await expect(page.locator('#ierr').getByRole('link', { name: 'Your settings' })).toBeVisible();
  await expect(page.locator('[aria-invalid=true]')).toHaveCount(0);
});
