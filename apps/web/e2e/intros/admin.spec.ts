import { expect, test, type Page } from '@playwright/test';
import { db, signIn } from '../helpers/booking';
import { look } from '../helpers/look';
import { be, button, clean, code, FOUNDER, mails, pair, PERSON, raw, stateOf, title } from './helpers';

// The owner's page. samokoro is the owner of the test server (KIT_OWNER_X_IDS), maya_builds is somebody signed in.

test.beforeEach(clean);

/** A match that waits for the owner. */
async function waits(at = 'aaaaaaaaaa') {
  const id = await pair();
  await db((sql) => sql`insert into kit.intros (code, founder_id, person_id, state, need, price_cents) values (${at}, ${id.founder}, ${id.person}, 'found', 'security', 40000)`);
  return id;
}
const admin = (page: Page) => signIn(page, 'samokoro', '/admin');
const part = (page: Page, name: string | RegExp) => page.locator('.dpart').filter({ has: page.getByRole('heading', { name, level: 2 }) });
/** First tap, second tap. */
async function tap(page: Page, inside: ReturnType<typeof part>, first: string, second: string) {
  await inside.getByRole('button', { name: first, exact: true }).first().click();
  await inside.locator('.dsure').getByRole('button', { name: second, exact: true }).click();
}
/** The founder pays, as they would. */
async function paid(page: Page, id: { founder: number }) {
  await db((sql) => sql`update kit.intros set state = 'yes', asked_at = now(), answered_at = now(), kind = 'developers', team = 'small', timing = 'month'`);
  await be(page, id.founder, FOUNDER.email);
  await page.goto(`/i/${await code()}`);
  await button(page, 'Meet them for $400').click();
  await button(page, 'Pay').click();
  await title(page, /Second name/);
}

test('nobody and a stranger find nothing: not the page, not an intro, not a logo', async ({ page }) => {
  const id = await waits();
  await db((sql) => sql`update kit.intro_people set logo = ${Buffer.from('89504e470d0a1a0a', 'hex')}, logo_type = 'image/png'`);
  const paths = ['/admin', '/i/aaaaaaaaaa', `/admin/logo/${id.founder}`];
  const closed = async () => {
    for (const path of paths) {
      const res = await page.request.get(path);
      expect(res.status(), path).toBe(404);
      expect(await res.text(), path).not.toMatch(/First name|Second name|one\.example|two\.example/);
    }
  };
  await closed();
  await signIn(page, 'maya_builds', '/');
  await closed();
  await admin(page);
  for (const path of paths) expect((await page.request.get(path)).status(), path).toBe(200);
});

test('a button of the owner does nothing for anyone else, or from another site', async ({ page, browser, baseURL }) => {
  await waits();
  await admin(page);
  // The very request the page sends, sent again by others.
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/admin'));
  await tap(page, part(page, /A match/), 'Not a fit', 'Drop it');
  const r = await sent;
  await expect.poll(stateOf).toBe('dropped');
  const [body, headers] = [r.postData()!, await r.allHeaders()];
  const send = async (who: string | null, origin?: string) => {
    await db((sql) => sql`update kit.intros set state = 'found', ended_at = null`);
    const ctx = await browser.newContext({ baseURL });
    const p = await ctx.newPage();
    if (who) await signIn(p, who, '/');
    const res = await ctx.request.post('/admin', { data: Buffer.from(body), headers: { 'content-type': headers['content-type'], accept: headers.accept, 'next-action': headers['next-action'], 'next-router-state-tree': headers['next-router-state-tree'], ...(origin ? { origin } : {}) } });
    const text = await res.text().catch(() => '');
    await ctx.close();
    return { state: await stateOf(), text };
  };
  expect((await send(null, baseURL)).state).toBe('found');
  const stranger = await send('maya_builds', baseURL);
  expect(stranger.state).toBe('found');
  expect(stranger.text).toContain("You can't do that.");
  expect((await send('samokoro', 'https://evil.example')).state).toBe('found');
  expect((await send('samokoro')).state).toBe('found');
  // And the owner's own, so that the ones above failed for the right reason.
  expect((await send('samokoro', baseURL)).state).toBe('dropped');
});

test('a match: both people as the other sees them, asked only at the second tap, and the email goes out', async ({ page }) => {
  const id = await waits();
  await admin(page);
  const match = part(page, 'A match to check');
  await expect(match).toContainText('Nobody is asked until you say so.');
  await expect(match.locator('.dwho').nth(0)).toContainText(/Wants to meet.*First name.*Startup founder.*Builds a security tool\..*one\.example/s);
  await expect(match.locator('.dwho').nth(1)).toContainText(/Needs it.*Second name.*Developer.*Needs: Security.*two\.example/s);
  await look(page, 'admin-match');
  await button(page, 'Ask them').click();
  expect(await stateOf()).toBe('found');
  await expect(match.locator('.dsure')).toContainText('We email Second name and ask if they’d like to meet First name.');
  await look(page, 'admin-sure');
  await button(page, 'Cancel').click();
  // The founder changes how they look while the owner has the page open: their yes was for something else.
  await db((sql) => sql`update kit.intro_people set name = 'Other name' where id = ${id.founder}`);
  await tap(page, match, 'Ask them', 'Ask them');
  await expect(page.locator('.dtold')).toHaveText('They changed their profile. Have a look again.');
  expect(await stateOf()).toBe('found');
  await expect(match).toContainText('Other name');
  await tap(page, match, 'Ask them', 'Ask them');
  await expect(page.locator('.dtold')).toHaveText('Asked. We’re emailing them now.');
  await expect(match).toHaveCount(0);
  expect(await stateOf()).toBe('asked');
  await expect.poll(async () => (await mails(page, PERSON.email)).length).toBe(1);
  expect((await mails(page, PERSON.email))[0].html).toContain('Other name');
});

test('not a fit is dropped, and one that moved on says so', async ({ page }) => {
  await waits();
  await admin(page);
  await tap(page, part(page, /A match/), 'Not a fit', 'Drop it');
  await expect(page.locator('.dtold')).toHaveText('Dropped. Neither of them hears of it.');
  expect(await stateOf()).toBe('dropped');
  await db((sql) => sql`update kit.intros set state = 'found', ended_at = null`);
  await page.reload();
  await db((sql) => sql`update kit.intros set state = 'dropped', ended_at = now()`);
  await tap(page, part(page, /A match/), 'Ask them', 'Ask them');
  await expect(page.locator('.dtold')).toHaveText('This has already moved on. Refresh to see where it is.');
  expect(await stateOf()).toBe('dropped');
});

test('a second refund waits, and goes back when the owner says so', async ({ page }) => {
  const id = await waits();
  await paid(page, id);
  await db((sql) => sql`update kit.intros set state = 'refund_asked', refund_why = 'not_right', refund_by = 'owner', refund_asked_at = now()`);
  await admin(page);
  const refunds = part(page, 'A refund to approve');
  await expect(refunds).toContainText('First name asked for $400 back. They say Second name isn’t the right person.');
  await look(page, 'admin-refund');
  await tap(page, refunds, 'Send $400 back', 'Send it back');
  await expect(page.locator('.dtold')).toHaveText('All of it is on its way back to their card.');
  expect(await stateOf()).toBe('refunded');
  await expect(refunds).toHaveCount(0);
});

test('stuck money says what to do, and is closed only where it can be', async ({ page }) => {
  const id = await waits();
  await paid(page, id);
  await db((sql) => sql`update kit.intros set state = 'refunding', refund_why = 'not_met', refunding_at = now(), owner_why = 'balance', owner_since = now()`);
  await admin(page);
  const stuck = part(page, 'Money that’s stuck');
  await expect(stuck).toContainText('This refund waits for money in our Stripe balance.');
  await expect(stuck.getByRole('button')).toHaveCount(0);
  await db((sql) => sql`update kit.intros set owner_why = 'refused'`);
  await page.reload();
  await look(page, 'admin-stuck');
  await tap(page, stuck, 'Close it here', 'They have it, close it');
  await expect(page.locator('.dtold')).toHaveText('Closed. Nobody gets an email about it.');
  expect(await stateOf()).toBe('refunded');
});

test('an email that never went out is sent again', async ({ page }) => {
  // A code of its own: the server's mail service remembers what it sent for the other.
  await waits('bbbbbbbbbb');
  await db(async (sql) => {
    await sql`update kit.intros set state = 'asked', asked_at = now()`;
    await sql`update kit.intro_people set approved = ${JSON.stringify({ name: FOUNDER.name, photoUrl: null, handle: null, site: `https://${FOUNDER.site}`, kind: 'founders', builds: 'security', words: null, makes: null })} where name = ${FOUNDER.name!}`;
    await sql`insert into kit.intro_emails (dedupe_key, kind, intro_id, gave_up_at, maybe_at, error) select 'ask:' || code, 'ask', id, now(), now(), 'timeout' from kit.intros`;
  });
  await admin(page);
  const unsent = part(page, 'Emails that didn’t arrive');
  await expect(unsent).toContainText('To Second name: the question to the person');
  await unsent.getByRole('button', { name: 'Send again' }).click();
  await expect(unsent.locator('.dsure')).toContainText('An earlier try may have arrived, so they could get it twice.');
  await button(page, 'Send it').click();
  await expect(page.locator('.dtold')).toHaveText('We’re sending it now.');
  await expect.poll(async () => (await mails(page, PERSON.email)).length).toBe(1);
});

test('two people paired by hand, one turned away and back, and emails on again', async ({ page }) => {
  await pair();
  await admin(page);
  await expect(page.locator('.desk')).toContainText('No intro needs you right now.');
  const free = part(page, /^In no intro right now/);
  await expect(free.locator('.drow')).toHaveCount(2);
  await expect(free).toContainText('Would love to meet: developers');
  await page.getByLabel('Who wants to meet, and pays').selectOption({ label: 'First name, one.example' });
  await page.getByLabel('Who we ask').selectOption({ label: 'Second name, two.example' });
  await look(page, 'admin-people');
  await tap(page, part(page, 'Pair two yourself'), 'Pair them', 'Pair them');
  await expect(page.locator('.dtold')).toHaveText('Paired. It waits above for your yes, and nobody was asked yet.');
  await expect(part(page, 'A match to check')).toBeVisible();
  expect(await stateOf()).toBe('found');

  const row = (name: string, inside: string | RegExp) => part(page, inside).locator('.drow', { hasText: name });
  await tap(page, row('First name', /^In an intro now/), 'Turn away', 'Turn away');
  await expect(page.locator('.dtold')).toHaveText('No new intros for them. They weren’t told.');
  expect(await stateOf()).toBe('dropped');
  await expect(part(page, 'Turned away')).toContainText('Pairs that were dropped stay dropped');
  await look(page, 'admin-away');
  await tap(page, row('First name', 'Turned away'), 'Let them back', 'Let them back');
  await expect(part(page, 'Turned away')).toHaveCount(0);
  expect(await stateOf()).toBe('dropped');

  await db((sql) => sql`insert into kit.intro_addresses (address, stopped_at) select left(translate(rtrim(encode(sha256(lower(email)::bytea), 'base64'), '='), '+/', '-_'), 22), now() from kit.intro_people where name = 'Second name'`);
  await page.reload();
  const off = part(page, 'Stopped our emails');
  await expect(off).toContainText('Only turn them on for someone who asked you to.');
  await tap(page, off, 'Turn emails on', 'Yes, they asked');
  await expect(page.locator('.dtold')).toHaveText('Our emails to them are on again.');
  await expect(off).toHaveCount(0);
});

test('a code that never went out is not offered again', async ({ page }) => {
  const id = await pair();
  await db((sql) => sql`insert into kit.intro_emails (dedupe_key, kind, person_id, address, nonce, gave_up_at, error) values ('confirm:x', 'confirm', ${id.person}, ${'a'.repeat(22)}, 'nonce', now(), 'timeout')`);
  await admin(page);
  const unsent = part(page, 'Emails that didn’t arrive');
  await expect(unsent).toContainText('They have to ask for a new one.');
  await expect(unsent.getByRole('button')).toHaveCount(0);
});

test('who asked to be on the home page: "Not now", and a match says when the person is there', async ({ page }) => {
  await waits('cccccccccc');
  const logo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await db((sql) => sql`update kit.intro_people set shown = true, photo_url = '/fixtures/maya_builds.png', logo = ${logo}, logo_type = 'image/png'`);
  await admin(page);
  const faces = part(page, /^Asked to be on the home page/);
  await expect(faces.locator('.drow')).toHaveCount(2);
  await expect(faces).toContainText('Startup founder');
  await look(page, 'admin-faces');
  await tap(page, faces.locator('.drow', { hasText: 'First name' }), 'Not now', 'Not now');
  await expect(faces.locator('.drow')).toHaveCount(1);
  await expect(page.locator('.dnote')).toHaveCount(0);
  await tap(page, faces, 'Show them', 'Show them');
  await expect(faces).toHaveCount(0);
  await expect(page.locator('.dnote')).toHaveText('Second name is on the home page right now, so First name could guess who it is.');
  await look(page, 'admin-guess');
  await page.reload();
  await expect(faces).toHaveCount(0);
  // The other way round: asked first, and then they want to be shown.
  await db((sql) => sql`update kit.intros set state = 'asked', asked_at = now()`);
  await db((sql) => sql`update kit.intro_people set front_look = null, front_ok = false`);
  await page.reload();
  await expect(faces.locator('.drow', { hasText: 'Second name' }).locator('.dnote')).toHaveText('Second name is in an intro right now, so the founder could guess who it is.');
  await expect(faces.locator('.dnote')).toHaveCount(1);
  await look(page, 'admin-guess-shown');
});

test('with a link of somebody else open, the owner still gets the owner’s view, and no other account its own', async ({ page }) => {
  const id = await waits('dddddddddd');
  const third = await db(async (sql) => Number((await sql`insert into kit.intro_people (name, kind, meets, builds, needs, other, site, email) values ('Third name', 'ai', '{shops}', 'design', '{}', '{}', 'https://three.example', 'third@three.example') returning id`)[0].id));
  await db((sql) => sql`update kit.intro_people set x_user_id = 'fx-maya_builds' where id = ${id.founder}`);
  await db((sql) => sql`update kit.intros set state = 'yes', asked_at = now(), answered_at = now(), kind = 'developers', team = 'small', timing = 'month'`);
  // The link first, then X in the same browser: signing in ends an opened link, so its cookie is put back.
  for (const [handle, sees] of [['samokoro', true], ['maya_builds', false]] as const) {
    await be(page, third, 'third@three.example');
    const opened = (await page.context().cookies()).filter((c) => c.name === 'kit_intro');
    expect(opened).toHaveLength(1);
    await signIn(page, handle, '/');
    await page.context().addCookies(opened);
    const res = await page.goto('/i/dddddddddd');
    expect(res!.status(), handle).toBe(sees ? 200 : 404);
    if (sees) {
      await expect(page.locator('.iperson')).toHaveCount(2);
      // Nor does it say that it is the page of the one whose link it was.
      await expect(page.locator('main :is(form, button):visible')).toHaveCount(0);
    } else expect(await page.content()).not.toMatch(/Second name|\$400/);
  }
});

test('the owner reads an intro, and nothing on it can be pressed', async ({ page }) => {
  await waits();
  await admin(page);
  await page.goto('/i/aaaaaaaaaa');
  await title(page, 'Waits for your yes');
  await expect(page.locator('.iperson')).toHaveCount(2);
  await expect(page.locator('main button')).toHaveCount(0);
  await look(page, 'owner-intro');
  // Someone who is not in it, or not the owner, never gets the data either.
  await page.context().clearCookies();
  expect(await raw(page, '/i/aaaaaaaaaa')).not.toContain('Second name');
});
