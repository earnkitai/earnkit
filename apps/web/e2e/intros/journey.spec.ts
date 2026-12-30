import { expect, test, type Page } from '@playwright/test';
import { signIn } from '../helpers/booking';
import { look } from '../helpers/look';
import { answer, be, button, byEmail, clean, code, codeFor, FOUNDER, link, mailLink, mails, match, pair, PERSON, raw, reach, stateOf, title, xIs } from './helpers';

// The whole way for both people. Payment and mail are the fakes that live in the server.

// One after another in one database (workers: 1).
test.beforeEach(clean);

test('two email people: form, code, yes, pay, name, introduction, five days, met', async ({ page }) => {
  test.setTimeout(90_000);
  await byEmail(page, FOUNDER);
  await link(page, 'See your intros').click();
  await expect(page.getByText('Nothing here yet.')).toBeVisible();
  await page.context().clearCookies();
  await byEmail(page, PERSON);
  await match(page);

  await page.goto(await mailLink(page, PERSON.email, /would like to meet you/));
  await title(page, 'Want to meet First name?');
  expect(page.url()).toMatch(/\/i\/[a-z2-7]{10}$/);
  await look(page, 'asked');
  await button(page, 'Yes, I’d like that').click();
  await title(page, 'Two quick things');
  await expect(button(page, 'Done')).toBeDisabled();
  await button(page, 'Back').click();
  await title(page, 'Want to meet First name?');
  await button(page, 'Yes, I’d like that').click();
  await button(page, '2 to 10').click();
  await button(page, 'This month').click();
  await button(page, 'Done').click();
  await title(page, 'Lovely.');

  await page.goto(await mailLink(page, FOUNDER.email, /./));
  await title(page, 'They’d like to meet you.');
  await expect(page.locator('.iperson')).toContainText('In a team of 2 to 10 people');
  await expect(page.locator('.iperson')).toContainText('Needs a security tool. Choosing this month.');
  await look(page, 'match');
  const at = new URL(page.url()).pathname;

  // Leaving the payment page changes nothing.
  await button(page, 'Meet them for $400').click();
  await expect(page.getByText('TEST PAGE')).toBeVisible();
  await button(page, 'Cancel').click();
  await title(page, 'They’d like to meet you.');
  expect(await stateOf()).toBe('yes');

  await button(page, 'Meet them for $400').click();
  await button(page, 'Pay').click();
  await title(page, 'Meet Second name.');
  await expect.poll(() => new URL(page.url()).search).toBe('');
  await look(page, 'name');
  await page.getByLabel('Your booking link').fill('https://evil.example/x');
  await button(page, 'Introduce us').click();
  await expect(page.locator('#ierr')).toContainText('Calendly');
  await page.getByLabel('Your booking link').fill('calendly.com/first/intro');
  await button(page, 'Introduce us').click();
  await title(page, 'You’re introduced.');
  await look(page, 'introduced');

  // The person sees the link to pick a time.
  await page.goto(await mailLink(page, PERSON.email, /would like to meet you/));
  await expect(link(page, 'Pick a time')).toHaveAttribute('href', 'https://calendly.com/first/intro');

  await page.goto('/test');
  await button(page, 'Five days later').click();
  const how = await mailLink(page, FOUNDER.email, /meet/i, 'say=not_met');
  await page.goto(how);
  await title(page, 'Did you and Second name meet?');
  // Opening it answered nothing: it only puts that button first.
  expect(await stateOf()).toBe('introduced');
  await expect(page.locator('.inext')).toHaveText('It didn’t happen');
  await page.goto(`${at}?say=met`);
  await expect(page.locator('.inext')).toHaveText('We met');
  await button(page, 'We met').click();
  await title(page, 'You two met.');
  await expect(link(page, 'Find creators')).toBeVisible();
  await page.goto('/intros');
  await expect(page.locator('.irow')).toContainText('You two met');
});

test('two X people: the answers survive the way to X, and a yes, a payment, and not the right person', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await xIs(page.context(), 'maya_builds');
  await answer(page, FOUNDER);
  await title(page, 'Last step');
  await page.getByRole('link', { name: 'Continue with X' }).click();
  await title(page, 'Where should we write?');
  await expect(page.getByLabel('Your name')).toHaveCount(0);
  await reach(page, FOUNDER, false);
  await page.getByLabel('Your six digits').fill(await codeFor(page, FOUNDER.email));
  await title(page, 'You’re in.');
  // One thing at a time: the line about what they make comes first.
  await button(page, 'Skip').click();
  const show = page.getByRole('switch', { name: /Show me on EarnKit/ });
  await expect(show).not.toBeChecked();
  await show.click();
  await expect(show).toBeChecked();
  await expect(show).not.toHaveAttribute('aria-busy');

  const other = await browser.newContext();
  const them = await other.newPage();
  await xIs(other, 'devtom');
  await answer(them, PERSON);
  await them.getByRole('link', { name: 'Continue with X' }).click();
  await reach(them, PERSON, false);
  await them.getByLabel('Your six digits').fill(await codeFor(them, PERSON.email));
  await title(them, 'You’re in.');
  await match(them);
  await them.goto('/intros');
  await link(them, 'Would you like to meet?').click();
  await button(them, 'Yes, I’d like that').click();
  await button(them, 'Just me').click();
  await button(them, 'Soon').click();
  await button(them, 'Done').click();
  await title(them, 'Lovely.');

  await page.goto('/intros');
  await link(page, 'See more').click();
  await expect(page.locator('.iperson')).toContainText('Works alone');
  await button(page, 'Meet them for $400').click();
  await button(page, 'Pay').click();
  await title(page, /^Meet .+\.$/);
  await expect(page.locator('.ilinks')).toContainText('@devtom');
  await button(page, 'Not the right person').click();
  await title(page, 'No problem.');
  await expect(page.locator('.ihint')).toContainText('money');
  await expect(page.locator('main')).not.toContainText('devtom');
  await expect.poll(stateOf).toBe('refunded');
  await page.reload();
  await expect(page.locator('.ihint')).toContainText('went back to the card');
  await other.close();
});

test('no, and nobody is told who said it', async ({ page }) => {
  const id = await pair();
  await match(page);
  const at = `/i/${await code()}`;
  await be(page, id.person, PERSON.email);
  await page.goto(at);
  await button(page, 'Not this time').click();
  await title(page, 'No problem.');
  await link(page, 'Change what I need').click();
  await title(page, 'Anything you need right now?');
  await expect(button(page, 'Security')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Hiring').click();
  await button(page, 'Save').click();
  await expect(page.locator('.iset')).toContainText('Security, Hiring');
  await be(page, id.founder, FOUNDER.email);
  await page.goto(at);
  await title(page, 'This one didn’t work out.');
  await page.goto('/intros');
  await expect(page.locator('.irow')).toHaveCount(0);
});

const yes = async () => {
  const { db } = await import('../helpers/booking');
  await db((sql) => sql`update kit.intros set state = 'yes', answered_at = now(), kind = 'developers', team = 'small', timing = 'month'`);
};

test('the founder lets it go, and the person hears no more than that it is over', async ({ page }) => {
  const id = await pair();
  await match(page);
  await yes();
  const at = `/i/${await code()}`;
  await be(page, id.founder, FOUNDER.email);
  await page.goto(at);
  await button(page, 'Not this time').click();
  await title(page, 'This one didn’t work out.');
  await be(page, id.person, PERSON.email);
  await page.goto(at);
  await title(page, 'This one is over.');
});

/** Paid, introduced, and the founder says it didn't happen. */
async function notMet(page: Page) {
  const id = await pair();
  await match(page);
  await yes();
  const at = `/i/${await code()}`;
  await be(page, id.founder, FOUNDER.email);
  await page.goto(at);
  await button(page, 'Meet them for $400').click();
  await button(page, 'Pay').click();
  await button(page, 'Introduce us').click();
  await title(page, 'You’re introduced.');
  await expect.poll(async () => (await mails(page, PERSON.email)).some((m) => /, meet /.test(m.subject))).toBe(true);
  await page.goto('/intros');
  await link(page, 'It didn’t happen').click();
  await expect(page.locator('.iterms')).toContainText('We check with Second name first, which takes at most 3 days.');
  await look(page, 'founder-how');
  await button(page, 'It didn’t happen').click();
  await title(page, 'Sorry it didn’t happen.');
  await expect(page.locator('main')).toContainText('We’re checking with Second name, which takes at most 3 days.');
  await look(page, 'founder-checking');
  expect(await stateOf()).toBe('refund_asked');
  await page.context().clearCookies();
  return { ...id, at };
}
test('introduced, but it did not happen: the person says the same, and the money goes back', async ({ page }) => {
  const { at, founder } = await notMet(page);
  await page.goto(await mailLink(page, PERSON.email, /^Did you and First name meet\?$/, 'say=not_met'));
  await title(page, 'Did you and First name meet?');
  await expect(page.locator('.inext')).toHaveText('It didn’t happen');
  await expect(page.locator('main')).not.toContainText(/\$|money|refund/i);
  await look(page, 'person-how');
  // Opening it decided nothing.
  expect(await stateOf()).toBe('refund_asked');
  await button(page, 'It didn’t happen').click();
  await title(page, 'Thanks for telling us.');
  await look(page, 'person-told');
  await expect.poll(stateOf).toBe('refunded');
  expect(await raw(page, at)).not.toMatch(/\$400|refund|40000/i);
  await be(page, founder, FOUNDER.email);
  await page.goto(at);
  await expect(page.locator('main')).toContainText('Your money went back to the card you paid with.');
});
test('the person says they met: the owner reads both, and decides', async ({ page }) => {
  const { person, founder, at } = await notMet(page);
  await signIn(page, 'samokoro', '/admin');
  await expect(page.locator('.dpart', { hasText: 'A refund we’re checking' })).toContainText('No answer from Second name yet.');
  await look(page, 'admin-checking');
  await be(page, person, PERSON.email);
  await page.goto('/intros');
  await link(page, 'Did you meet?').click();
  await button(page, 'We met').click();
  await title(page, 'Thanks for telling us.');
  expect(await stateOf()).toBe('refund_asked');
  await be(page, founder, FOUNDER.email);
  await page.goto(at);
  await expect(page.locator('main')).toContainText('We’re having a look ourselves.');
  expect(await raw(page, at)).not.toMatch(/personSays|says they met/);
  await page.context().clearCookies();
  await signIn(page, 'samokoro', '/admin');
  const part = page.locator('.dpart', { hasText: 'A refund to approve' });
  await expect(part).toContainText('They say they didn’t meet Second name. Second name says they met.');
  await look(page, 'admin-both');
  await part.getByRole('button', { name: 'Send $400 back' }).click();
  await part.getByRole('button', { name: 'Send it back' }).click();
  await expect.poll(stateOf).toBe('refunded');
});
test('no answer in three days: the first refund goes out by itself', async ({ page }) => {
  await notMet(page);
  await page.goto('/test');
  await button(page, 'Five days later').click();
  await expect.poll(stateOf).toBe('refunded');
});

test('one click on Pay is one payment page, however often they press', async ({ page }) => {
  const id = await pair();
  await match(page);
  await yes();
  await be(page, id.founder, FOUNDER.email);
  await page.goto(`/i/${await code()}`);
  let posts = 0;
  await page.route(/\/i\//, async (route) => {
    if (route.request().method() === 'POST') { posts++; await new Promise((r) => setTimeout(r, 800)); }
    await route.continue();
  });
  await button(page, 'Meet them for $400').dblclick();
  await expect(button(page, 'One moment')).toHaveAttribute('aria-busy', 'true');
  await button(page, 'One moment').dispatchEvent('click');
  await expect(page.getByText('TEST PAGE')).toBeVisible();
  expect(posts).toBe(1);
});

test('back from Stripe before the payment is there: it says so, and nothing is shown', async ({ page }) => {
  test.setTimeout(60_000);
  const id = await pair();
  await match(page);
  await yes();
  const at = `/i/${await code()}`;
  await be(page, id.founder, FOUNDER.email);
  await page.goto(`${at}?paid=1`);
  await title(page, 'Getting their name.');
  await expect(page.locator('h1')).toHaveText('We don’t see your payment yet.', { timeout: 20_000 });
  await expect(page.locator('main')).not.toContainText('Second name');
  await link(page, 'I didn’t pay').click();
  await title(page, 'They’d like to meet you.');
});

test('before the payment nothing of the person is in the page, its data, or any answer', async ({ page }) => {
  const id = await pair({ x: true });
  await match(page);
  const at = `/i/${await code()}`;
  const { db } = await import('../helpers/booking');
  await db((sql) => sql`update kit.intro_people set other = '{"needs":"marker words"}', logo = '\\x89504e47', logo_type = 'image/png', photo_url = 'https://img.example/face.jpg' where id = ${id.person}`);
  const secrets = /second name|two\.example|devtom|marker words|face\.jpg|"personId"|"person_id"/i;
  await be(page, id.founder, FOUNDER.email);
  const seen: string[] = [];
  page.on('response', async (r) => { if (!/_next\/static|hero/.test(r.url())) seen.push(await r.text().catch(() => '')); });
  for (const state of ['asked', 'yes']) {
    if (state === 'yes') await yes();
    for (const path of [at, `${at}?paid=1`, `${at}?say=met`, '/intros']) {
      expect(await raw(page, path), `${state} ${path}`).not.toMatch(secrets);
      const rsc = await page.request.get(path, { headers: { RSC: '1' } });
      expect(await rsc.text(), `${state} ${path} data`).not.toMatch(secrets);
    }
    expect((await page.request.get(`${at}/logo`)).status()).toBe(404);
  }
  await page.goto(at);
  await button(page, 'Not this time').click();
  await title(page, 'This one didn’t work out.');
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.join('\n')).not.toMatch(secrets);
});
