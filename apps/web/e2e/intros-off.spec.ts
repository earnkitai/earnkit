import { expect, test } from '@playwright/test';
import { db, signIn } from './helpers/booking';
import { seed } from './helpers/seed';
import { signLink } from './intros/helpers';

// While intros are off nothing of them can be found, but that emails already sent can still be stopped. That the rest is as it was is what the other specs say.

test('intros are off: no page, no picture, no test page, no word of them', async ({ page }) => {
  await seed(false);
  for (const path of ['/intro', '/intro?q=code', '/intro/open?l=x', '/intro/opengraph-image', '/intro/logo/1', '/intros', '/intros/needs', '/i/aaaaaaaaaa', '/i/aaaaaaaaaa/logo', '/creators/join', '/test', '/test/mail', '/test/pay/cs_1', '/test/open'])
    expect((await page.request.get(path)).status(), path).toBe(404);
  // Its link is not one of ours, so it says so; but it is there.
  expect((await page.request.get('/intro/off?l=x')).status()).toBe(400);
  await signIn(page, 'maya_builds', '/home');
  for (const path of ['/', '/home', '/people', '/people/welcome', '/creators', '/docs', '/sitemap.xml']) expect(await (await page.request.get(path)).text(), path).not.toMatch(/href="\/intros?["/?]|\/intro<|Get an intro/);
});

test('intros are off: the pages read nothing, for somebody who has intros and is signed in', async ({ page }) => {
  await seed(false);
  await signIn(page, 'maya_builds', '/');
  const link = await db(async (sql) => {
    await sql`truncate kit.intro_people, kit.intros restart identity cascade`;
    const person = (x: string | null, name: string) => sql`insert into kit.intro_people (x_user_id, name, kind, meets, builds, needs, other, site, email) values (${x}, ${name}, 'founders', '{developers}', 'security', '{other}', '{"needs":"secret need"}', 'https://secretsite.example', ${`${name.split(' ')[0].toLowerCase()}@secretmail.example`}) returning id`;
    const [[me], [them]] = [await person('fx-maya_builds', 'Secretme'), await person(null, 'Secretthem')];
    await sql`insert into kit.intros (code, founder_id, person_id, state, need, price_cents, asked_at) values ('aaaaaaaaaa', ${them.id}, ${me.id}, 'asked', 'security', 40000, now())`;
    return signLink({ kind: 'person', personId: Number(them.id), email: 'secretthem@secretmail.example' });
  });
  for (const path of ['/intro', '/intro?q=in', `/intro/switch?l=${link}`, '/intros', '/intros/needs', '/i/aaaaaaaaaa', '/i/aaaaaaaaaa?paid=1']) {
    const res = await page.request.get(path);
    expect(res.status(), path).toBe(404);
    // Both what is drawn and the data beside it.
    for (const headers of [{ rsc: '0' }, { rsc: '1' }]) expect(await (await page.request.get(path, { headers })).text(), path).not.toMatch(/secret|You’re in|checking your payment/i);
  }
  await db((sql) => sql`truncate kit.intro_people, kit.intros restart identity cascade`);
});

test('intros are off: the calls page has the bar and the footer it had', async ({ page }) => {
  await seed(false);
  await page.goto('/people/welcome');
  await expect(page.locator('nav .links a')).toHaveText(['Find people', 'Docs']);
  for (const name of ['Take calls', 'Creators', 'Docs']) await expect(page.locator('footer.wfoot').getByRole('link', { name, exact: true })).toBeVisible();
});

test('intros are off: the owner\'s page, the docs, the terms and the files for assistants are what they were', async ({ page }) => {
  await seed(false);
  await db((sql) => sql`insert into kit.intro_people (name, kind, meets, builds, site, email) values ('Secretme', 'founders', '{developers}', 'security', 'https://secretme.example', 'secretme@example.com')`);
  await signIn(page, 'samokoro', '/admin');
  await expect(page.locator('h1')).toHaveText('Needs you');
  await expect(page.locator('main h2')).toHaveText(["Emails that didn't arrive", 'Who people looked for', 'Open offers']);
  await expect(page.locator('.desk')).toHaveCount(0);
  expect((await page.request.get('/admin/logo/1')).status()).toBe(404);
  for (const path of ['/admin', '/docs', '/terms', '/privacy', '/llms.txt', '/llms-full.txt', '/people', '/creators']) {
    const text = await (await page.request.get(path)).text();
    expect(text, path).not.toMatch(/Secretme|get_intro|\$400|Resend|Get an intro/);
  }
  expect((await page.request.get('/people')).url()).toMatch(/\/people$/);
  await db((sql) => sql`truncate kit.intro_people restart identity cascade`);
});
