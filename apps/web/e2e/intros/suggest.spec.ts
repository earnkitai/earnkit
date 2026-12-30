import { expect, test, type Page } from '@playwright/test';
import { db, signIn } from '../helpers/booking';
import { look } from '../helpers/look';
import { be, button, clean, code, FOUNDER, mailLink, mails, pair, PERSON, raw, stateOf, title } from './helpers';

// Pairs the fake model thinks of (lib/intros/fake-ai.ts), and what the owner does with them.

test.beforeEach(clean);

/** Two who fit no rule, and a suggestion for them. */
async function suggested(page: Page) {
  const id = await pair();
  await db(async (sql) => {
    await sql`update kit.intro_people set needs = '{}', updated_at = now() - make_interval(mins => id::int)`;
    await sql`update kit.intro_people set makes = 'security checks for small fintech teams' where id = ${id.founder}`;
  });
  await page.goto('/test');
  await button(page, 'Look for suggestions').click();
  await expect.poll(() => db(async (sql) => (await sql`select 1 from kit.intro_suggestions`).length)).toBe(1);
  await signIn(page, 'samokoro', '/admin');
  return id;
}
const ideas = (page: Page) => page.locator('.dpart').filter({ has: page.getByRole('heading', { name: 'A suggestion', level: 2 }) });
async function tap(page: Page, name: string) {
  await ideas(page).getByRole('button', { name, exact: true }).click();
  await ideas(page).locator('.dsure').getByRole('button', { name, exact: true }).click();
}

test('a suggestion: asked at the owner’s second tap, and nobody is told of a need or a timing', async ({ page }) => {
  const id = await suggested(page);
  await expect(ideas(page)).toContainText('Nobody is asked until you say so.');
  await expect(ideas(page)).toContainText('Why: The person sells online, and the founder makes checkouts safer.');
  await look(page, 'admin-suggestion');
  expect(await db(async (sql) => (await sql`select 1 from kit.intros`).length)).toBe(0);
  await tap(page, 'Ask them');
  await expect(page.locator('.dtold')).toHaveText('Asked. We’re emailing them now.');
  await expect(ideas(page)).toHaveCount(0);
  expect(await stateOf()).toBe('asked');

  await page.context().clearCookies();
  await page.goto(await mailLink(page, PERSON.email, /would like to meet you/));
  await expect(page.locator('.iperson')).toContainText('Makes security checks for small fintech teams.');
  const at = `/i/${await code()}`;
  expect(await raw(page, at)).not.toContain('checkouts safer');
  await button(page, 'Yes, I’d like that').click();
  await title(page, 'One quick thing');
  await expect(page.getByText('When are you choosing?')).toHaveCount(0);
  await look(page, 'yes-no-need');
  await button(page, '2 to 10').click();
  await button(page, 'Done').click();
  await expect.poll(stateOf).toBe('yes');

  await be(page, id.founder, FOUNDER.email);
  await page.goto(at);
  await expect(button(page, 'Meet them for $400')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/choosing|looking|needs/i);
  await look(page, 'founder-no-need');
});

test('skipped, it never comes back', async ({ page }) => {
  await suggested(page);
  await tap(page, 'Skip');
  await expect(page.locator('.dtold')).toHaveText('Skipped. We won’t suggest these two again.');
  await expect(ideas(page)).toHaveCount(0);
  await page.goto('/test');
  await button(page, 'Look for suggestions').click();
  await page.goto('/admin');
  // The other way round is the same pair.
  await expect(ideas(page)).toHaveCount(0);
  expect(await db(async (sql) => (await sql`select 1 from kit.intros`).length)).toBe(0);
  expect(await mails(page, PERSON.email)).toHaveLength(0);
});
