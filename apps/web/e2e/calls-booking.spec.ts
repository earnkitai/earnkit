import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { seed } from './helpers/seed';
import { db, MAYA_WALLET, PAYER, row, signIn } from './helpers/booking';
import { look, slowScripts } from './helpers/look';

// v8.0 Task 5: finding someone, asking, and a booked call as two accounts, on the fake escrow. KIT_SHOTS=<folder> saves screenshots.
const MARK = 'private-marker-4711';
const LINK = `https://cal.com/${MARK}`;
const H = 3600_000;
const D = 24 * H;
const MIN = 60_000;
const ZONE = 'Asia/Kolkata';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const title = (page: Page, name: string | RegExp) => expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
const alert = (page: Page) => page.locator('main').getByRole('alert').filter({ hasText: /./ });

type Two = { founder: Page; person: Page; close: () => Promise<void> };

/** devtom (the founder, with a test signer for Base Account) and maya_builds (who takes calls at $200), each in their own browser. */
async function two(browser: Browser, baseURL: string, o: { ready?: boolean } = {}): Promise<Two> {
  const open: BrowserContext[] = [];
  const person = await (async (c) => (open.push(c), c.newPage()))(await browser.newContext({ baseURL, timezoneId: ZONE }));
  const founder = await (async (c) => (open.push(c), c.newPage()))(await browser.newContext({ baseURL, timezoneId: ZONE }));
  await founder.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);
  await signIn(person, 'maya_builds', '/docs');
  await signIn(founder, 'devtom', '/docs');
  await takesCalls(o.ready !== false);
  return { founder, person, close: async () => void (await Promise.all(open.map((c) => c.close()))) };
}

const takesCalls = (ready: boolean) =>
  db(async (sql) => {
    await sql`
      update kit.creators set live = true, call_on = true, call_price = 200, call_roles = '{founder}', call_for = '{pitch,feedback}', call_not_for = '{fundraising,agency}',
        formats_on = '{}', email = 'maya@example.com', call_link = ${ready ? LINK : null}, payout_address = ${ready ? MAYA_WALLET : null}, payout_via = ${ready ? 'wallet' : null}
      where handle_lc = 'maya_builds'`;
  });

/** Someone else to talk to, on the list only. */
const others = () =>
  db(async (sql) => {
    for (const [h, name, price, role, bio] of [['ana_ships', 'Ana Lima', 250, 'engineer', 'Leads infrastructure at a fintech'], ['ravi_ai', 'Ravi Shah', 100, 'founder', 'Owns a 12 person design studio'], ['leapark', 'Lea Park', 150, 'operator', 'Runs growth at a payroll startup']] as const)
      await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, bio, avatar_url, live, call_on, call_price, call_roles, call_for, call_not_for, formats_on, x_followers)
        values (${`o-${h}`}, ${h}, ${h}, ${name}, ${bio}, ${`/fixtures/${h}.png`}, true, true, ${price}, ${[role]}, '{pitch}', '{}', '{}', 5000)`;
  });

async function ask(founder: Page, note = 'Draftbase turns commits into a changelog your users read. I would love 15 minutes to show you.'): Promise<string> {
  await founder.goto('/@maya_builds/ask');
  await founder.getByLabel('What do you want to talk about?').fill(note);
  await button(founder, 'Send to Maya').click();
  await expect(founder).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  return founder.url().split('/').pop()!;
}
/** Asked, yes, paid. Both pages are on the booking. */
async function paid(t: Two): Promise<string> {
  const code = await ask(t.founder);
  await t.person.goto(`/b/${code}`);
  await button(t.person, 'Say yes').click();
  await title(t.person, 'You said yes');
  await t.founder.reload();
  await button(t.founder, 'Pay on Base').click();
  await title(t.founder, 'Pick a time');
  await t.person.reload();
  return code;
}
/** The value of a time box, `ms` from now, in the browser's zone (+5:30). */
const inBox = (ms: number) => new Date(Date.now() + ms + 5.5 * H).toISOString().slice(0, 16);
async function setTime(page: Page, label: string, ms: number) {
  await page.getByLabel(label).fill(inBox(ms));
  await button(page, 'Save the time').click();
}
/** Moves the call into the past: it started `ago` ago, entered three days before that. */
const started = (code: string, ago: number) =>
  db((sql) => {
    const at = Date.now() - ago;
    return sql`update kit.bookings set call_at = ${new Date(at)}, call_times = '[]', live_at = ${new Date(at - 3 * D)}, funded_at = ${new Date(at - 4 * D)}, call_fix_by = null,
      call_off_by = ${new Date(at - D)}, flag_by = ${new Date(at + 15 * MIN + D)} where code = ${code}`;
  });

test.beforeEach(async () => {
  await seed(false);
  await db((sql) => sql`truncate kit.call_wants`);
});

test('/people: everyone, a role, a search, and an email when nobody fits', async ({ page }) => {
  await signIn(page, 'maya_builds', '/docs');
  await takesCalls(true);
  await others();
  await page.context().clearCookies();
  await page.goto('/people');
  await title(page, 'Who would you love to meet?');
  const cards = page.getByRole('list', { name: 'People' }).getByRole('listitem');
  await expect(cards).toHaveCount(4);
  await look(page, '01-people');
  await button(page, 'Engineer').click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Ana Lima');
  await expect(cards).toContainText('$250');
  await button(page, 'Everyone').click();
  const search = page.getByRole('searchbox');
  await search.fill('payroll');
  // Typing alone sends nothing and saves nothing.
  await expect(cards).toHaveCount(4);
  await search.press('Enter');
  await expect(cards).toHaveCount(1);
  await expect(cards.getByRole('link')).toHaveAttribute('href', '/@leapark');
  await search.fill('');
  await expect(cards).toHaveCount(4);
  // Someone fits the words, only not in this role: they are shown, and nothing is saved.
  await button(page, 'Engineer').click();
  await search.fill('payroll');
  await search.press('Enter');
  await expect(page.getByText('Nobody who picked Engineer fits that yet. This person does.')).toBeVisible();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Lea Park');
  await expect(page.getByLabel('Your email')).toHaveCount(0);
  await look(page, '02-people-other-role');
  await button(page, 'Everyone').click();
  await search.fill('astronaut <b>in Lagos</b>');
  await button(page, 'Search').click();
  await expect(page.getByText('Nobody like that yet')).toBeVisible();
  await expect(page.getByText("Leave your email and we'll write if someone fits.")).toBeVisible();
  await look(page, '02-people-nobody');
  await page.getByLabel('Your email').fill('tom@');
  await button(page, 'Send').click();
  await expect(alert(page)).toHaveText("We couldn't read that email address.");
  await page.getByLabel('Your email').fill('tom@example.com');
  await button(page, 'Send').click();
  await expect(page.getByText("Thank you. We'll write if someone fits.")).toBeVisible();
  const wants = await db((sql) => sql`select wants, email from kit.call_wants`);
  expect(wants.map((w) => ({ ...w }))).toEqual([{ wants: 'astronaut <b>in Lagos</b>', email: 'tom@example.com' }]);
});

test('ask: signed out, the text and topic survive X sign-in, and nothing is sent until the tap here', async ({ page }) => {
  await signIn(page, 'maya_builds', '/docs');
  await takesCalls(true);
  await page.context().clearCookies();
  await page.goto('/@maya_builds');
  await page.getByRole('link', { name: 'Ask for a call' }).click();
  await title(page, 'Ask Maya for a call');
  await expect(page.getByText('$200 for 15 minutes')).toBeVisible();
  await expect(page.getByText("Maya doesn't take calls for fundraising or agency services.")).toBeVisible();
  await expect(page.getByText('Free to ask. $250 with our fee, only if Maya says yes.')).toBeVisible();
  await button(page, 'Continue with X to send').click();
  await expect(alert(page)).toHaveText("Add a line about what you'd like to talk about.");
  await button(page, 'Get feedback').click();
  await page.getByLabel('What do you want to talk about?').fill('A look at our pricing page');
  await look(page, '03-ask-signed-out');
  const asked = page.waitForRequest((r) => new URL(r.url()).pathname === '/x/start');
  await button(page, 'Continue with X to send').click();
  expect(new URL((await asked).url()).searchParams.get('next')).toBe('/@maya_builds/ask');
  await page.waitForLoadState();
  await signIn(page, 'devtom', '/@maya_builds/ask');
  await expect(page.getByLabel('What do you want to talk about?')).toHaveValue('A look at our pricing page');
  await expect(button(page, 'Get feedback')).toHaveAttribute('aria-pressed', 'true');
  expect(await db((sql) => sql`select 1 from kit.bookings`)).toHaveLength(0);
  await button(page, 'Send to Maya').click();
  await title(page, 'Sent to Maya');
  const b = await row(page.url().split('/').pop()!);
  expect([b.format, b.call_topic, b.brief, b.price_cents, b.state]).toEqual(['call', 'feedback', 'A look at our pricing page', 20000, 'requested']);
  // Sent: the box is empty next time.
  await page.goto('/@maya_builds/ask');
  await expect(page.getByLabel('What do you want to talk about?')).toHaveValue('');
});

test('ask: your own page, calls off, who may ask, and the daily limit', async ({ page }) => {
  await signIn(page, 'maya_builds', '/docs');
  await takesCalls(true);
  await page.goto('/@maya_builds/ask');
  await title(page, 'This is your page');
  await look(page, '04-ask-own-page');
  await signIn(page, 'devtom', '/docs');
  for (let i = 0; i < 3; i++) {
    const code = await ask(page, `Try ${i}`);
    await db((sql) => sql`update kit.bookings set state = 'cancelled', closed_at = now() where code = ${code}`);
  }
  await page.goto('/@maya_builds/ask');
  await page.getByLabel('What do you want to talk about?').fill('One more thing');
  await button(page, 'Send to Maya').click();
  await expect(alert(page)).toHaveText('You asked @maya_builds 3 times in the last day. You can ask again tomorrow.');
  await expect(page.getByRole('link', { name: 'See who else takes calls' })).toHaveAttribute('href', '/people');
  await expect(page.getByLabel('What do you want to talk about?')).toHaveValue('One more thing');
  await look(page, '05-ask-limit');
  await db((sql) => sql`update kit.creators set request_rule = 'min_followers', request_min_followers = 1000000 where handle_lc = 'maya_builds'`);
  await page.goto('/@maya_builds/ask');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.locator('main .kglass')).toContainText('1,000,000');
  await db((sql) => sql`update kit.creators set call_on = false, request_rule = 'anyone' where handle_lc = 'maya_builds'`);
  await page.goto('/@maya_builds/ask');
  await title(page, "Maya isn't taking calls right now");
  await look(page, '06-ask-calls-off');
  expect((await page.goto('/@nobody_here_x/ask'))?.status()).toBe(404);
});

test('the whole way: ask, another price, yes, pay, a time, the call, paid out', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!, { ready: false });
  const { founder, person } = t;
  const code = await ask(founder);
  // No email yet: asked for, never promised.
  await title(founder, 'Sent to Maya');
  await expect(founder.getByText('We\'ll email you')).toHaveCount(0);
  await look(founder, '10-founder-sent-no-email');
  await founder.getByLabel('Where should we write when Maya answers?').fill('tom@example.com');
  await button(founder, 'Save').click();
  await expect(founder.getByText("We'll email you when Maya answers.")).toBeVisible();
  await look(founder, '11-founder-sent');

  await person.goto('/bookings');
  const needs = person.getByRole('list', { name: 'Needs you' });
  await expect(needs).toContainText('$200 · Pitch me your product · Tom Reyes');
  await expect(needs).toContainText(/Tom would like a call with you. Answer by .*. After that the request closes./);
  await look(person, '12-person-bookings');
  await needs.getByRole('link').first().click();
  await title(person, 'Tom Reyes');
  await expect(person.locator('main')).not.toContainText('$250');
  await look(person, '13-person-request');
  await button(person, 'Not for me').click();
  await title(person, 'What should we tell Tom?');
  await look(person, '14-person-say-no');
  await button(person, "I'd do it for a different price").click();
  await person.getByLabel('Your price in dollars').fill('300');
  await person.getByLabel('Add a line (optional)').fill('This one needs some reading first.');
  await look(person, '15-person-other-price');
  await button(person, 'Suggest it').click();
  // The first answer needs a booking link and a wallet.
  await title(person, 'Almost done');
  await look(person, '16-person-almost-done');
  await button(person, 'Paste a wallet address').click();
  await expect(alert(person)).toHaveText('Add your booking link first.');
  await person.getByLabel('Your booking link').fill('https://evil.example/maya');
  const wallet = async () => {
    await button(person, 'Paste a wallet address').click();
    await person.getByLabel('Wallet address or name').fill(MAYA_WALLET);
    await button(person, 'Next').click();
    await button(person, 'Suggest $300').click();
  };
  await wallet();
  await expect(alert(person)).toHaveText('Use an https link to your page on Calendly, Cal.com, Google Calendar, SavvyCal or TidyCal.');
  await person.getByLabel('Your booking link').fill(`cal.com/${MARK}`);
  await wallet();
  await title(person, 'You suggested $300');
  await look(person, '17-person-suggested');

  await founder.reload();
  await title(founder, 'Maya suggests $300');
  await expect(founder.locator('.klines')).toContainText('You would pay$375');
  await expect(founder.getByText('This one needs some reading first.')).toBeVisible();
  await look(founder, '18-founder-suggested');
  // The lists show the price on offer: $300, and $375 with the fee on /home (for a founder who takes calls too).
  await founder.goto('/bookings');
  await expect(founder.getByRole('list', { name: 'Needs you' })).toContainText('$300 · Pitch me your product · Maya ChenMaya suggests $300.');
  await expect(founder.locator('main')).not.toContainText('$200');
  await look(founder, '18-founder-bookings-suggested');
  await db((sql) => sql`update kit.creators set live = true, call_on = true, call_price = 100, call_roles = '{founder}', call_for = '{advice}' where handle_lc = 'devtom'`);
  await founder.goto('/home');
  const waiting = founder.getByRole('list', { name: 'Needs you' });
  await expect(waiting).toContainText('Maya suggests $300');
  await expect(waiting).toContainText('$375');
  await expect(waiting).not.toContainText('$250');
  await look(founder, '18-founder-home-suggested');
  await db((sql) => sql`update kit.creators set live = false, call_on = false where handle_lc = 'devtom'`);
  await founder.goto(`/b/${code}`);
  await button(founder, 'Accept and pay').click();
  await title(founder, 'Your call with Maya');
  await expect(founder.locator('.klines')).toContainText('You pay$375');
  await expect(founder.getByText("If Maya doesn't show up, tell us within a day and you get all $375 back.")).toBeVisible();
  await expect(founder.getByText("If you two remember it differently, or it isn't clear, EarnKit decides.")).toBeVisible();
  await expect(founder.locator('main')).not.toContainText(/apple|card/i);
  await look(founder, '19-founder-pay');
  await person.reload();
  await title(person, 'Tom said yes to $300');
  await look(person, '20-person-said-yes');

  expect(await founder.content()).not.toContain(MARK);
  await button(founder, 'Pay on Base').click();
  await title(founder, 'Pick a time');
  expect((await row(code)).state).toBe('funded');
  await expect(founder.getByRole('link', { name: "Open Maya's calendar" })).toHaveAttribute('href', LINK);
  await expect(founder.getByText('India Standard Time')).toBeVisible();
  await look(founder, '21-founder-pick-time');
  await person.reload();
  await title(person, 'Tom paid');
  await expect(person.getByText('Your $300 is locked until after the call.')).toBeVisible();
  await look(person, '22-person-paid-no-time');

  await setTime(founder, 'When is your call?', -H);
  await expect(alert(founder)).toHaveText('Pick a time in the future.');
  await setTime(founder, 'When is your call?', 5 * D);
  await title(founder, "You're booked with Maya");
  await expect(founder.getByText("If you booked it on Maya's calendar, the link to join is in your invite.")).toBeVisible();
  await expect(founder.getByRole('link', { name: "Open Maya's calendar" })).toHaveAttribute('href', LINK);
  const at = new Date((await row(code)).call_at);
  expect(at.toISOString().slice(0, 16)).toBe(new Date(Date.now() + 5 * D).toISOString().slice(0, 16));
  const shown = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: ZONE }).format(at).replace(/\u202f/g, ' ');
  await expect(founder.locator('.kwhen')).toContainText(`${shown}, 15 minutes`);
  await expect(founder.locator('.kwhen')).toContainText('India Standard Time');
  await look(founder, '23-founder-booked');
  const file = founder.waitForEvent('download');
  await button(founder, 'Add to calendar').click();
  expect((await file).suggestedFilename()).toBe('call.ics');
  await person.reload();
  await title(person, 'Booked with Tom Reyes');
  await look(person, '24-person-booked');
  await person.goto('/bookings');
  await expect(person.getByRole('list', { name: 'Requests to you' })).toContainText('Call on');

  await started(code, H);
  await founder.reload();
  await title(founder, 'How was the call with Maya?');
  await look(founder, '25-founder-how');
  await person.goto(`/b/${code}`);
  await title(person, 'How was the call with Tom?');
  await expect(person.getByText(/^You're paid after .*, unless one of you tells us something went wrong\.$/)).toBeVisible();
  await look(person, '26-person-how');
  // The person's word pays nothing, and they are asked once.
  await button(person, 'It went fine').click();
  await expect(person.getByText('Thank you. Good to hear it went fine.')).toBeVisible();
  expect((await row(code)).state).toBe('live');
  await button(founder, 'It went fine').click();
  await title(founder, "That's it");
  await look(founder, '27-founder-done');
  expect((await row(code)).state).toBe('released');
  await person.reload();
  await title(person, '$300 is yours');
  await expect(person.getByText(/^It's in your wallet \(0x3C44…93BC\), as USDC on Base\.$/)).toBeVisible();
  await look(person, '28-person-paid');
  await founder.goto('/bookings');
  await expect(founder.getByRole('link', { name: 'Ask again' })).toHaveAttribute('href', '/@maya_builds/ask');
  await t.close();
});

test('the time: the person picks one, the founder agrees, moves it, and five moves are the most', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const code = await paid(t);
  await button(person, 'Enter the time myself').click();
  await setTime(person, 'When is your call?', 5 * H);
  await expect(alert(person)).toHaveText('Pick a time at least 24 hours from now.');
  await setTime(person, 'When is your call?', 4 * D);
  await title(person, 'Booked with Tom Reyes');
  await expect(person.getByText("We asked Tom if this time works. If Tom doesn't confirm it and we don't hear from them after the call, EarnKit looks at it and decides.")).toBeVisible();
  await look(person, '30-person-suggested-time');
  await founder.reload();
  await title(founder, 'Maya suggests a time');
  await expect(founder.getByText("If you don't confirm it and we don't hear from you after the call, EarnKit looks at it and decides.")).toBeVisible();
  await look(founder, '30-founder-offered-time');
  await founder.goto('/bookings');
  await expect(founder.getByRole('list', { name: 'Needs you' })).toContainText("Maya suggests a time");
  await founder.goto(`/b/${code}`);
  await button(founder, 'That works').click();
  await title(founder, "You're booked with Maya");
  expect((await row(code)).call_agreed).toBe(true);
  // Maya picked it, so no invite has the link yet.
  await expect(founder.getByText("Book this time on Maya's calendar too, so you get the link to join.")).toBeVisible();
  await look(founder, '31-founder-agreed');
  await button(founder, 'I need to move it').click();
  await title(founder, 'Move the call');
  await look(founder, '31-founder-move');
  await setTime(founder, 'The new time', 6 * D);
  await title(founder, "You're booked with Maya");
  await db((sql) => sql`update kit.bookings set call_moves = '{"founder":5}' where code = ${code}`);
  await founder.reload();
  await button(founder, 'I need to move it').click();
  await expect(founder.getByText("You've moved this call 5 times, which is the most we can do. You can still call it off.")).toBeVisible();
  await look(founder, '32-founder-move-limit');
  await founder.keyboard.press('Escape');
  await title(founder, "You're booked with Maya");
  await expect(founder.getByRole('heading', { level: 1 })).toBeFocused();
  // Under 24 hours: said kindly, with a way to reach them.
  await db((sql) => sql`update kit.bookings set call_at = now() + interval '5 hours', call_off_by = now() - interval '19 hours', flag_by = now() + interval '30 hours', call_moves = '{}' where code = ${code}`);
  await founder.reload();
  await button(founder, 'Call it off').click();
  await expect(founder.getByText("It's less than 24 hours away, so you can't call it off now.")).toBeVisible();
  await expect(founder.getByRole('link', { name: 'Message Maya on X' })).toHaveAttribute('href', 'https://x.com/maya_builds');
  await t.close();
});

test('called off by the founder: the money line first, then 24 hours for the person', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const code = await paid(t);
  await setTime(founder, 'When is your call?', 5 * D);
  await title(founder, "You're booked with Maya");
  await button(founder, 'Call it off').click();
  await expect(founder.getByText(/^All \$250 comes back to you in 24 hours, unless Maya tells us you already had the call\./)).toBeVisible();
  await look(founder, '40-founder-call-off');
  expect((await row(code)).call_decision).toBeNull();
  await button(founder, 'Call it off').click();
  await title(founder, 'Your call is off');
  await look(founder, '41-founder-off');
  // The calendar goes with it.
  expect(await founder.content()).not.toContain(MARK);
  await person.goto(`/b/${code}`);
  await title(person, 'Tom called it off');
  await look(person, '42-person-off');
  await button(person, 'We already had the call').click();
  await look(person, '43-person-already-had');
  await button(person, 'Yes, we had it').click();
  await title(person, 'We asked Tom');
  await founder.reload();
  await title(founder, 'Maya says you already had the call');
  await look(founder, '44-founder-claim');
  await button(founder, "No, we didn't").click();
  await button(founder, 'Send').click();
  await title(founder, 'EarnKit is looking at this');
  expect((await row(code)).state).toBe('flagged');
  await t.close();
});

test('moved by the other side while "Call it off?" is open: refused, and the page says the call is still on', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const code = await paid(t);
  await setTime(founder, 'When is your call?', 5 * D);
  await title(founder, "You're booked with Maya");
  await button(founder, 'Call it off').click();
  await title(founder, 'Call it off?');
  await person.reload();
  await button(person, 'I need to move it').click();
  await setTime(person, 'The new time', 30 * H);
  await title(person, 'Booked with Tom Reyes');
  await expect.poll(async () => new Date((await row(code)).call_at).getTime()).toBeLessThan(Date.now() + 31 * H);
  await button(founder, 'Call it off').click();
  await title(founder, 'Maya suggests a time');
  await expect(alert(founder)).toHaveText('Your call is still on. The time changed before you called it off.');
  expect((await row(code)).call_decision).toBeNull();
  await look(founder, '48-founder-still-on');
  // Pressing again on the new date works, and the message goes.
  await button(founder, 'Call it off').click();
  await button(founder, 'Call it off').click();
  await title(founder, 'Your call is off');
  await expect(alert(founder)).toHaveCount(0);
  await t.close();
});

test('called off by the person: all of it goes back at once', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const code = await paid(t);
  await button(person, 'Call it off').click();
  await expect(person.getByText("Tom gets all the money back right away, and you aren't paid for this one.")).toBeVisible();
  await look(person, '45-person-call-off');
  await button(person, 'Call it off').click();
  await title(person, 'Tom got the money back');
  await look(person, '46-person-refunded');
  expect((await row(code)).state).toBe('refunded');
  await founder.reload();
  await title(founder, 'All $250 is back with you');
  await expect(founder.getByText('Maya called it off.')).toBeVisible();
  await look(founder, '47-founder-refunded');
  await t.close();
});

test('a disagreement: both sides, one private note each, and the owner decides in /admin', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const code = await paid(t);
  await setTime(founder, 'When is your call?', 5 * D);
  await title(founder, "You're booked with Maya");
  await started(code, H);
  await founder.reload();
  await button(founder, "Maya didn't show up").click();
  await founder.getByLabel('Anything we should know? (optional)').fill('Waited ten minutes <script>alert(1)</script>');
  await expect(founder.getByText('Maya sees this too.')).toBeVisible();
  await look(founder, '50-founder-no-show');
  await button(founder, 'Tell EarnKit').click();
  await title(founder, 'Sorry about that');
  await expect(founder.getByText(/^We've asked Maya what happened\. If Maya agrees, or we don't hear back by .*, all \$250 comes back to you\. If Maya remembers it differently, EarnKit looks at it and decides\.$/)).toBeVisible();
  await expect(founder.locator('.klines')).toHaveCount(0);
  await look(founder, '51-founder-waiting');
  // The person's own lists name it, with the deadline and what silence does.
  for (const [path, name] of [['/home', '51-person-home'], ['/bookings', '51-person-bookings']] as const) {
    await person.goto(path);
    await expect(person.locator('main')).toContainText("Tom says the call didn't happen");
    await expect(person.locator('main')).toContainText(/Answer by .*, or Tom gets the money back\./);
    await look(person, name);
  }
  await person.goto(`/b/${code}`);
  await title(person, "Tom says the call didn't happen");
  await expect(person.getByText('Waited ten minutes <script>alert(1)</script>')).toBeVisible();
  await look(person, '52-person-answer');
  const owner = await (await browser.newContext({ baseURL })).newPage();
  await signIn(owner, 'samokoro', '/admin');
  // Not the owner's while someone still has time to answer.
  await expect(owner.getByRole('list', { name: 'Bookings that need you' })).toHaveCount(0);
  await button(person, "That's not what happened").click();
  await person.getByLabel('In your own words (optional)').fill('The link did not work. I wrote at 10:04.');
  await button(person, 'Send').click();
  await title(person, 'EarnKit is looking at this');
  await person.getByLabel('Anything to add?').fill('private-note-for-earnkit');
  await look(person, '53-person-review');
  await button(person, 'Send').click();
  await expect(person.getByText('You added')).toBeVisible();
  await founder.reload();
  await title(founder, 'EarnKit is looking at this');
  await expect(founder.getByText('The link did not work. I wrote at 10:04.')).toBeVisible();
  expect(await founder.content()).not.toContain('private-note-for-earnkit');
  await look(founder, '54-founder-review');

  await owner.reload();
  const item = owner.getByRole('list', { name: 'Bookings that need you' }).getByRole('listitem').filter({ hasText: code });
  await expect(item).toContainText('Waited ten minutes');
  await expect(item).toContainText('I wrote at 10:04');
  await expect(item).toContainText('private-note-for-earnkit');
  await expect(item).toContainText(/Decide by .* or the founder is refunded in full\./);
  await look(owner, '55-admin-disagree');
  await item.getByRole('link', { name: code }).click();
  await title(owner, 'Tom Reyes asked Maya Chen for a call');
  await look(owner, '56-owner-booking');
  await owner.goto('/admin');
  await expect(button(owner, 'Refund @devtom $250')).toBeVisible();
  await button(owner, 'Pay @maya_builds $200').click();
  await expect(owner.getByText('Nothing needs you.')).toBeVisible();
  expect((await row(code)).state).toBe('released');
  await founder.reload();
  await title(founder, 'Maya has been paid');
  await expect(founder.getByText('EarnKit looked at what both of you told us. $200 went to Maya, and $50 was our fee.')).toBeVisible();
  await look(founder, '56-founder-decided');
  await person.reload();
  await title(person, '$200 is yours');
  await expect(person.getByText(/^EarnKit looked at what both of you told us\. It's in your wallet/)).toBeVisible();
  await look(person, '56-person-decided');
  await owner.context().close();
  await t.close();
});

test('the person reports a no-show: the money line, and the founder can still say it went fine', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const code = await paid(t);
  await setTime(founder, 'When is your call?', 5 * D);
  await title(founder, "You're booked with Maya");
  await started(code, H);
  await person.goto(`/b/${code}`);
  await button(person, "Tom didn't show up").click();
  await button(person, 'Tell EarnKit').click();
  await title(person, 'Sorry about that');
  await expect(person.getByText(/If Tom remembers it differently, EarnKit looks at it and decides\.$/)).toBeVisible();
  await expect(person.locator('.klines')).toHaveCount(0);
  await look(person, '57-person-waiting');
  await founder.reload();
  await title(founder, "Maya says the call didn't happen");
  await look(founder, '58-founder-answer');
  await button(founder, 'It went fine after all').click();
  await expect(founder.getByText('This pays Maya now.')).toBeVisible();
  await button(founder, 'Yes, it went fine').click();
  await title(founder, "That's it");
  expect((await row(code)).state).toBe('released');
  await t.close();
});

test('every way it ends before paying', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  await others();
  const { founder, person } = t;
  const code = await ask(founder);
  await person.goto(`/b/${code}`);
  await button(person, 'Not for me').click();
  await button(person, 'Not what I take calls for').click();
  await title(person, 'You passed on this one');
  await look(person, '60-person-declined');
  await founder.reload();
  await title(founder, "Maya can't take this one");
  await expect(founder.getByText("You haven't paid anything. These people take product pitches:")).toBeVisible();
  await expect(founder.getByRole('list', { name: 'People who take calls' }).getByRole('listitem')).toHaveCount(3);
  await look(founder, '61-founder-declined');
  const set = (state: string, more = {}) => db((sql) => sql`update kit.bookings set ${sql({ state, decline_reason: null, closed_at: new Date(), ...more })} where code = ${code}`);
  const seen = async (f: string, p: string, name?: string) => {
    await founder.goto(`/b/${code}`);
    await title(founder, f);
    if (name) await look(founder, name);
    await person.goto(`/b/${code}`);
    await title(person, p);
  };
  await set('expired');
  await seen("Maya didn't answer in time", 'This request has ended', '62-founder-expired');
  await set('lapsed', { accepted_at: new Date() });
  await seen('The time to pay ran out', "This call isn't going ahead", '63-founder-lapsed');
  await set('cancelled', { accepted_at: null });
  await seen('You took your request back', 'Tom took the request back');
  // And the button that does it.
  await db((sql) => sql`delete from kit.bookings`);
  const again = await ask(founder);
  await button(founder, 'Take it back').click();
  await title(founder, 'Take your request back?');
  await button(founder, 'Take it back').click();
  await title(founder, 'You took your request back');
  expect((await row(again)).state).toBe('cancelled');
  await t.close();
});

test('a payment still on its way says so, and offers no second one', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const code = await ask(t.founder);
  await t.person.goto(`/b/${code}`);
  await button(t.person, 'Say yes').click();
  await title(t.person, 'You said yes');
  await db((sql) => sql`insert into kit.operator_txs (chain_id, nonce, booking_id, op, status, call, hashes, raw_last, max_fee, prio_fee, gas, sent_at) select 84532, 900001, id, 'authorize', 'sent', '{}'::jsonb, ${[`0x${'ab'.repeat(32)}`]}, '0x', 1, 1, 1, now() from kit.bookings where code = ${code}`);
  await t.founder.goto(`/b/${code}`);
  await title(t.founder, 'Still confirming your payment');
  await expect(button(t.founder, 'Pay on Base')).toHaveCount(0);
  await look(t.founder, '64-founder-confirming');
  await t.close();
});

test('wrong viewers: a stranger gets a 404, signed out goes to sign-in, and no page or payload has what is not theirs', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  await db((sql) => sql`update kit.creators set email = 'tom-private@example.com' where handle_lc = 'devtom'`);
  const { founder, person } = t;
  const code = await paid(t);
  const stranger = await (await browser.newContext({ baseURL })).newPage();
  await signIn(stranger, 'ana_ships', '/docs');
  expect((await stranger.goto(`/b/${code}`))?.status()).toBe(404);
  expect((await stranger.goto('/admin'))?.status()).toBe(404);
  expect((await person.goto('/admin'))?.status()).toBe(404);
  await stranger.context().clearCookies();
  const out = await stranger.request.get(`/b/${code}`, { maxRedirects: 0 });
  expect(out.headers()['location']).toContain('/x/start?next=');
  const read = async (p: Page, path: string) => (await Promise.all([{}, { RSC: '1' }].map(async (headers) => (await p.request.get(path, { headers: headers as Record<string, string> })).text()))).join('\n');
  // The founder who paid has the link, and nothing else that is private.
  const f = await read(founder, `/b/${code}`);
  expect(f).toContain(MARK);
  for (const secret of [MAYA_WALLET, 'maya@example.com']) expect(f.toLowerCase()).not.toContain(secret.toLowerCase());
  const p = await read(person, `/b/${code}`);
  for (const secret of [PAYER, 'tom-private@example.com', '25000', '$250', MARK]) expect(p.toLowerCase()).not.toContain(secret.toLowerCase());
  for (const path of ['/people', '/@maya_builds/ask', '/bookings', '/@maya_builds']) for (const who of [founder, stranger]) expect(await read(who, path), path).not.toContain(MARK);
  // The same tap from the wrong account: the action itself refuses.
  await person.goto(`/b/${code}`);
  await button(person, 'Call it off').click();
  const sent = person.waitForRequest((r) => r.method() === 'POST' && !!r.headers()['next-action']);
  await button(person, 'Call it off').click();
  const r = await sent;
  await title(person, 'Tom got the money back');
  await db((sql) => sql`update kit.bookings set state = 'funded', call_decision = null, void_tx = null, closed_at = null where code = ${code}`);
  await signIn(stranger, 'ana_ships', '/docs');
  const res = await stranger.request.post(`/b/${code}`, { headers: { 'next-action': r.headers()['next-action'], 'content-type': r.headers()['content-type'], accept: 'text/x-component', origin: new URL(stranger.url()).origin }, data: r.postData() ?? '' });
  expect(await res.text()).toContain('Booking not found.');
  expect((await row(code)).state).toBe('funded');
  await stranger.context().close();
  await t.close();
});

test('/admin: saved searches, and call emails that did not arrive, with why', async ({ page }) => {
  await signIn(page, 'maya_builds', '/docs');
  await takesCalls(true);
  await db(async (sql) => {
    await sql`insert into kit.call_wants (wants, email) values ('someone who runs payments', 'leo@example.com'), ('Someone who runs payments', null)`;
    await sql`update kit.creators set email = 'maya@bücher.example' where handle_lc = 'maya_builds'`;
  });
  await signIn(page, 'devtom', '/docs');
  const code = await ask(page);
  await expect.poll(async () => (await db((sql) => sql`select 1 from kit.notifications where booking_code = ${code}`)).length).toBeGreaterThan(0);
  await db((sql) => sql`update kit.notifications set email_error = 'bad address', emailed_at = null where booking_code = ${code} and kind = 'call_requested'`);
  await signIn(page, 'samokoro', '/admin');
  const mail = page.getByRole('list', { name: "Emails that didn't arrive" });
  await expect(mail).toContainText('@maya_builds');
  await expect(mail).toContainText("The email address on their account isn't one we can send to.");
  const wants = page.getByRole('list', { name: 'Who people looked for' });
  await expect(wants).toContainText('2 times');
  await look(page, '70-admin-lists');
  await button(page, 'Delete leo@example.com').click();
  await expect(wants).not.toContainText('leo@example.com');
  expect(await db((sql) => sql`select 1 from kit.call_wants where email is not null`)).toHaveLength(0);
});

test('a time less than a day away: said before saving; the zone is the one of that day; and an old refund date is never used', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const code = await paid(t);
  const founder = await (await browser.newContext({ baseURL, timezoneId: 'America/New_York', storageState: await t.founder.context().storageState() })).newPage();
  await founder.goto(`/b/${code}`);
  const box = founder.getByLabel('When is your call?');
  const local = (at: Date) => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/New_York' }).format(at).replace(' ', 'T');
  const said = founder.getByText("This is less than 24 hours away, so you won't be able to call it off. If Maya doesn't show up and doesn't answer us, EarnKit looks at it and decides.");
  // Winter or summer, by the day chosen.
  for (const days of [20, 40, 60, 80]) {
    const at = new Date(Date.now() + days * D);
    await box.fill(local(at));
    const zone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'long', timeZone: 'America/New_York' }).formatToParts(at).find((p) => p.type === 'timeZoneName')!.value;
    await expect(founder.getByText(zone, { exact: true })).toBeVisible();
  }
  await expect(said).toHaveCount(0);
  await box.fill(local(new Date(Date.now() + 5 * H)));
  await expect(said).toBeVisible();
  await look(founder, '35-founder-close-time');
  expect((await row(code)).call_at).toBeNull();
  await box.fill(local(new Date(Date.now() + 5 * D)));
  await expect(said).toHaveCount(0);
  await button(founder, 'Save the time').click();
  await title(founder, "You're booked with Maya");

  // Read above 48 hours away, pressed below it: not called off, and asked again with the new date.
  await button(founder, 'Call it off').click();
  await expect(founder.getByText(/comes back to you in 24 hours, unless/)).toBeVisible();
  // An earlier time they had entered is now under 48 hours away.
  const at = new Date(Date.now() + 47 * H);
  await db((sql) => sql`update kit.bookings set call_times = ${sql.json([at.toISOString()])} where code = ${code}`);
  await button(founder, 'Call it off').click();
  await expect(alert(founder)).toHaveText('When the money comes back has changed. Here is the new time.');
  await expect(founder.getByText(/^All \$250 comes back to you after .*, unless Maya/)).toBeVisible();
  expect((await row(code)).call_decision).toBeNull();
  await look(founder, '36-founder-refund-changed');
  await button(founder, 'Call it off').click();
  await title(founder, 'Your call is off');
  expect(new Date((await row(code)).call_decision.dueAt).getTime()).toBe(at.getTime() + 15 * MIN + D);
  await founder.context().close();
  await t.close();
});

test('emails: turned off is said and one tap turns them on; paid with none, still asked', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const mail = async (handle: string) => (await db((sql) => sql`select email, email_bookings from kit.creators where handle_lc = ${handle}`))[0];
  await db((sql) => sql`update kit.creators set email = 'tom@example.com', email_bookings = false where handle_lc = 'devtom'`);
  await ask(founder);
  await expect(founder.getByText("Your booking emails are off, so we can't write when Maya answers.")).toBeVisible();
  await look(founder, '37-founder-emails-off');
  await button(founder, 'Turn them on').click();
  await expect(founder.getByText("We'll email you when Maya answers.")).toBeVisible();
  expect(await mail('devtom')).toMatchObject({ email: 'tom@example.com', email_bookings: true });
  await db((sql) => sql`delete from kit.bookings`);
  await paid(t);
  await db((sql) => sql`update kit.creators set email = null, email_bookings = false where handle_lc = 'devtom'`);
  await founder.reload();
  const box = founder.getByLabel('Where should we write about this call?');
  await expect(box).toBeVisible();
  await expect(founder.getByText('This turns on emails about your bookings.')).toBeVisible();
  await look(founder, '38-founder-paid-no-email');
  await box.fill('tom2@example.com');
  await button(founder, 'Save').click();
  await expect(box).toHaveCount(0);
  await title(founder, 'Pick a time');
  expect(await mail('devtom')).toMatchObject({ email: 'tom2@example.com', email_bookings: true });

  // /calls/live: off is said, Done alone changes nothing, and Done waits until the page can save.
  await db((sql) => sql`update kit.creators set email = 'maya@example.com', email_bookings = false where handle_lc = 'maya_builds'`);
  await person.goto('/calls/live');
  await expect(person.getByText('Your booking emails are off now, and an address here turns them on.')).toBeVisible();
  await look(person, '39-person-live-emails-off');
  await button(person, 'Done').click();
  await expect(person).toHaveURL(/\/home$/);
  expect(await mail('maya_builds')).toMatchObject({ email: 'maya@example.com', email_bookings: false });
  const slow = await slowScripts(person);
  await person.goto('/calls/live', { waitUntil: 'commit' });
  await person.locator('input[type=email]').fill('maya2@example.com');
  await expect(button(person, 'Done')).toBeDisabled();
  slow.release();
  await slow.ready('input[type=email]');
  await button(person, 'Done').click();
  await expect(person).toHaveURL(/\/home$/);
  expect(await mail('maya_builds')).toMatchObject({ email: 'maya2@example.com', email_bookings: true });
  await t.close();
});

test('Escape closes one layer at a time and never drops what was typed', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!, { ready: false });
  const { founder, person } = t;
  const code = await ask(founder);
  await person.goto(`/b/${code}`);
  await button(person, 'Say yes').click();
  await title(person, 'Almost done');
  const link = person.getByLabel('Your booking link');
  await link.fill(LINK);
  await button(person, 'Paste a wallet address').click();
  await person.getByLabel('Wallet address or name').fill(MAYA_WALLET);
  await person.keyboard.press('Escape');
  await expect(person.getByRole('dialog')).toHaveCount(0);
  await expect(link).toHaveValue(LINK);
  await expect(button(person, 'Paste a wallet address')).toBeFocused();
  await link.press('Escape');
  await expect(link).toHaveValue(LINK);
  await button(person, 'Paste a wallet address').click();
  await expect(person.getByLabel('Wallet address or name')).toHaveValue(MAYA_WALLET);
  await person.keyboard.press('Escape');
  // Nothing typed: Escape goes back, and the screen behind is read out.
  await link.fill('');
  await link.press('Escape');
  await title(person, 'Tom Reyes');
  await expect(person.getByRole('heading', { level: 1 })).toBeFocused();
  await t.close();
});

test('typed before the page is interactive: the search, the ask, the time and the older forms keep it', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const code = await paid(t);
  await db((sql) => sql`update kit.creators set price_post = 60, price_video = 100, formats_on = '{post,video}', email = null where handle_lc = 'maya_builds'`);
  const early = async (page: Page, path: string, selector: string, text: string, press: string | RegExp) => {
    const slow = await slowScripts(page);
    await page.goto(path, { waitUntil: 'commit' });
    await page.locator(selector).fill(text);
    await expect(button(page, press)).toBeDisabled();
    slow.release();
    await slow.ready(selector);
    await expect(page.locator(selector)).toHaveValue(text);
    await expect(button(page, press)).toBeEnabled();
    await button(page, press).click();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  };
  await early(t.founder, '/people', 'input[type=search]', 'maya', 'Search');
  await expect(t.founder.getByRole('list', { name: 'People' }).getByRole('listitem')).toHaveCount(1);
  await early(t.founder, `/b/${code}`, 'input[type=datetime-local]', inBox(5 * D), 'Save the time');
  await title(t.founder, "You're booked with Maya");
  await early(t.founder, '/@maya_builds/ask', 'textarea', 'Typed on a slow phone', 'Send to Maya');
  await title(t.founder, 'Sent to Maya');
  expect((await row(t.founder.url().split('/').pop()!)).brief).toBe('Typed on a slow phone');
  // A tap on Copy before the page can copy is never lost: the button waits.
  await t.person.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const [path, name] of [['/calls/live', 'Copy link'], ['/home', /\/@maya_builds$/]] as const) {
    const held = await slowScripts(t.person);
    await t.person.goto(path, { waitUntil: 'commit' });
    await expect(button(t.person, name)).toBeDisabled();
    const tap = button(t.person, name).click();
    held.release();
    await tap;
    await expect.poll(() => t.person.evaluate(() => navigator.clipboard.readText())).toMatch(/\/@maya_builds$/);
    await t.person.evaluate(() => navigator.clipboard.writeText(''));
    await t.person.unrouteAll({ behavior: 'ignoreErrors' });
  }
  await early(t.person, '/home', '#hemail', 'maya@slow.example', 'Save email');
  await expect.poll(async () => (await db((sql) => sql`select email from kit.creators where handle_lc = 'maya_builds'`))[0].email).toBe('maya@slow.example');
  await early(t.person, '/home', '#hwont', 'No gambling', "Save I don't do");
  await expect.poll(async () => (await db((sql) => sql`select wont_do from kit.creators where handle_lc = 'maya_builds'`))[0].wont_do).toBe('No gambling');

  // The older search on /creators, which looks as you type.
  const old = await slowScripts(t.founder);
  await t.founder.goto('/creators', { waitUntil: 'commit' });
  await t.founder.getByRole('searchbox').fill('nobodyatall');
  old.release();
  await expect(t.founder.getByText(/nobodyatall/).first()).toBeVisible();
  await expect(t.founder.getByRole('searchbox')).toHaveValue('nobodyatall');
  await t.founder.unrouteAll({ behavior: 'ignoreErrors' });

  // The post request form: every kind of box in it.
  const slow = await slowScripts(t.founder);
  await t.founder.goto('/@maya_builds?book=video', { waitUntil: 'commit' });
  await t.founder.getByLabel('Brief').fill('Show the changelog');
  await t.founder.getByLabel('Offer').fill('140');
  await t.founder.getByText('Tags @handle').click();
  await t.founder.locator('[data-f=email]').fill('tom@slow.example');
  slow.release();
  await slow.ready('[data-f=brief]');
  await expect(t.founder.getByLabel('Brief')).toHaveValue('Show the changelog');
  await expect(t.founder.getByLabel('Handle to tag')).toHaveValue('@devtom');
  await button(t.founder, 'Send request').click();
  await expect(t.founder).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  const b = await row(t.founder.url().split('/').pop()!);
  expect([b.format, b.brief, b.price_cents, b.must_tag]).toEqual(['video', 'Show the changelog', 14000, 'devtom']);
  await t.close();
});

test('long names and long words fit, and the keyboard alone gets through', async ({ browser, baseURL }) => {
  const t = await two(browser, baseURL!);
  const { founder, person } = t;
  const code = await ask(founder, 'https://averyveryverylongaddress.example.com/with/a/long/path/that/never/breaks/anywhere/at/all');
  await db((sql) => sql`update kit.creators set name = 'Wilhelminafeatherstonehaughcholmondeleythird', bio = 'https://averyveryverylongaddress.example.com/with/a/long/path' where handle_lc in ('devtom', 'maya_builds')`);
  for (const [page, name] of [[founder, '80-long-founder'], [person, '81-long-person']] as const) {
    await page.goto(`/b/${code}`);
    await look(page, name);
  }
  await founder.goto('/people');
  await look(founder, '82-long-people');
  await founder.goto('/@maya_builds/ask');
  await look(founder, '83-long-ask');

  await db((sql) => sql`update kit.creators set name = 'Tom Reyes' where handle_lc = 'devtom'`);
  await person.reload();
  const tabTo = async (text: string) => {
    for (let i = 0; i < 30; i++) {
      await person.keyboard.press('Tab');
      const [name, line] = await person.evaluate(() => [document.activeElement?.textContent, getComputedStyle(document.activeElement!).outlineStyle]);
      if (name === text) return expect(line).toBe('solid');
    }
    throw new Error(`Tab never reached ${text}`);
  };
  await tabTo('Not for me');
  await person.keyboard.press('Enter');
  await expect(person.getByRole('heading', { level: 1 })).toBeFocused();
  await tabTo('Back');
  await person.keyboard.press('Enter');
  await tabTo('Say yes');
  await person.keyboard.press('Enter');
  await title(person, 'You said yes');
  await expect(person.getByRole('heading', { level: 1 })).toBeFocused();
  await t.close();
});
