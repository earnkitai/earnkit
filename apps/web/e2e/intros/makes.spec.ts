import { expect, test, type Page } from '@playwright/test';
import { db } from '../helpers/booking';
import { look } from '../helpers/look';
import { answer, be, button, clean, codeFor, FOUNDER, link, mailLink, match, pair, PERSON, raw, reach, signLink, title, typed, xIs } from './helpers';

// The line about what someone makes: drafted from their website by the fake model that lives in the server (lib/intros/fake-ai.ts).

test.beforeEach(clean);

const DRAFT = 'security checks for small fintech teams';
const box = (page: Page) => page.getByRole('textbox', { name: /makes$/ });
const makes = (name = FOUNDER.name!) => db(async (sql) => (await sql`select makes from kit.intro_people where name = ${name}`)[0].makes as string | null);
async function arrive(page: Page, site: string) {
  await answer(page, FOUNDER);
  await button(page, 'Use email instead').click();
  await reach(page, { ...FOUNDER, site }, true);
  await page.getByLabel('Your six digits').fill(await codeFor(page, FOUNDER.email));
  await title(page, 'You’re in.');
}

test('a draft from their website, changed and confirmed, is what the person reads', async ({ page }) => {
  await arrive(page, FOUNDER.site!);
  await expect(box(page)).toHaveValue(DRAFT);
  await expect(page.locator('.imakes')).toHaveText('First name makes');
  await expect(link(page, 'See your intros')).toBeVisible();
  await look(page, 'in-draft');
  expect(await makes()).toBeNull();
  await box(page).fill('tools at acme.com');
  await button(page, 'Looks right').click();
  await expect(page.locator('#ierr')).toHaveText('No web address here. They see your website too.');
  await look(page, 'in-bad');
  await box(page).fill('security checks for banks');
  await box(page).press('Enter');
  await expect(box(page)).toHaveCount(0);
  await expect(page.locator('.inext')).toHaveText('See your intros');
  expect(await makes()).toBe('security checks for banks');
  await look(page, 'in-done');
  // Again: there is a line, so nothing is asked.
  await page.reload();
  await title(page, 'You’re in.');
  await expect(box(page)).toHaveCount(0);

  await link(page, 'See your intros').click();
  await expect(page.locator('.iset')).toContainText('security checks for banks');
  await page.locator('.iset a', { hasText: 'You make' }).click();
  await title(page, 'What do you make?');
  await expect(box(page)).toHaveValue('security checks for banks');
  await look(page, 'edit-makes');
  await box(page).fill(DRAFT);
  await button(page, 'Save').click();
  await expect(page.locator('.iset')).toContainText(DRAFT);

  // The person they'd like to meet.
  await db((sql) => sql`insert into kit.intro_people (name, kind, meets, builds, needs, other, site, email) values (${PERSON.name!}, 'developers', '{shops}', 'devtools', '{security}', '{}', ${`https://${PERSON.site}`}, ${PERSON.email})`);
  await match(page);
  await page.context().clearCookies();
  await page.goto(await mailLink(page, PERSON.email, /would like to meet you/));
  await expect(page.locator('.iperson')).toContainText(`Makes ${DRAFT}.`);
  await look(page, 'asked-makes');
});

test('left alone, it blocks nothing, and nobody else sees the draft', async ({ page }) => {
  await arrive(page, FOUNDER.site!);
  await expect(box(page)).toHaveValue(DRAFT);
  await button(page, 'Skip').click();
  await expect(box(page)).toHaveCount(0);
  await link(page, 'See your intros').click();
  await title(page, 'Your intros');
  await expect(page.locator('.iset')).toContainText('Add a line');
  expect(await makes()).toBeNull();
  const person = await db(async (sql) => Number((await sql`insert into kit.intro_people (name, kind, meets, builds, needs, other, site, email) values (${PERSON.name!}, 'developers', '{shops}', 'devtools', '{security}', '{}', ${`https://${PERSON.site}`}, ${PERSON.email}) returning id`)[0].id));
  await match(page);
  await be(page, person, PERSON.email);
  await link(page, 'Would you like to meet?').click();
  await expect(page.locator('.iperson')).toContainText('Builds a security tool.');
  expect(await raw(page, page.url())).not.toContain('fintech');
});

test('nothing clear, or no answer: an empty box they can fill or leave', async ({ page }) => {
  for (const site of ['quiet.example', 'broken.example']) {
    await clean();
    await page.context().clearCookies();
    await page.goto('/');
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await arrive(page, site);
    await expect(box(page)).toHaveValue('');
    await expect(button(page, 'Looks right')).toBeDisabled();
    await expect(link(page, 'See your intros')).toBeVisible();
    await look(page, `in-${site}`);
  }
  await box(page).fill('bread');
  await button(page, 'Looks right').click();
  await expect.poll(() => makes()).toBe('bread');
});

test('a website that takes too long: they wait ten seconds at most, and can leave before', async ({ page }) => {
  test.setTimeout(60_000);
  await arrive(page, 'slow.example');
  await expect(page.getByText('We’re reading your website.')).toBeVisible();
  await expect(link(page, 'See your intros')).toBeVisible();
  await look(page, 'in-reading');
  await expect(box(page)).toHaveValue('', { timeout: 11_000 });
  await button(page, 'Skip').click();
  await expect(page.locator('.inext')).toHaveText('See your intros');
});

test('taking the line away again', async ({ page }) => {
  const id = await pair();
  await db((sql) => sql`update kit.intro_people set makes = 'bread' where id = ${id.founder}`);
  await typed(page, id.founder, FOUNDER.email);
  await page.goto('/intros/makes');
  await box(page).fill('');
  await button(page, 'Leave it out').click();
  await expect(page.locator('.iset')).toContainText('Add a line');
  expect(await makes()).toBeNull();
});

test('over a link from an email the line can be read, and changed only after typing a code', async ({ page }) => {
  const id = await pair();
  await db((sql) => sql`update kit.intro_people set makes = 'bread' where id = ${id.founder}`);
  await be(page, id.founder, FOUNDER.email);
  await page.goto('/intros/makes');
  await title(page, 'First name makes bread.');
  await expect(box(page)).toHaveCount(0);
  await look(page, 'makes-prove');
  await button(page, 'Send me a code').click();
  await title(page, 'Check your email');
  await page.getByLabel('Your six digits').fill(await codeFor(page, FOUNDER.email));
  await title(page, 'You’re in.');
  // Opening an email of ours afterwards takes nothing away.
  await page.goto(`/intro/open?l=${signLink({ kind: 'person', personId: id.founder, email: FOUNDER.email })}`);
  await page.goto('/intros/makes');
  await box(page).fill('cakes');
  await button(page, 'Save').click();
  await expect(page.locator('.iset')).toContainText('cakes');
  // The proof itself opens nothing as an address.
  await page.context().clearCookies();
  await page.goto(`/intro/open?l=${signLink({ kind: 'typed', personId: id.founder, email: FOUNDER.email })}`);
  await page.goto('/intros/makes');
  await expect(box(page)).toHaveCount(0);
});
test('with an X account the way to show it is them is X', async ({ page, context }) => {
  const id = await pair({ x: true });
  await be(page, id.founder, FOUNDER.email);
  await page.goto('/intros/makes');
  await expect(box(page)).toHaveCount(0);
  await xIs(context, 'maya_builds');
  await link(page, 'Continue with X').click();
  await expect(box(page)).toBeVisible();
});
