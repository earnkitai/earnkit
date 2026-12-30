import { createHash, createHmac } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { db } from '../helpers/booking';
import { seed } from '../helpers/seed';

/** As lib/intros/links.ts signs, with the secret of a dev server. (That module can't be loaded here: it opens the database.) */
export function signLink(l: { kind: string; personId: number; email: string; code?: string }, now = new Date()): string {
  const address = createHash('sha256').update(l.email.toLowerCase()).digest('base64url').slice(0, 22);
  const body = `${l.kind}.${l.personId}.${l.code ?? ''}.${address}.${Math.floor(now.getTime() / 1000)}`;
  return `${body}.${createHmac('sha256', 'earnkit-dev-only-secret-do-not-use-in-production').update(`kit-intro-link:${body}`).digest('base64url')}`;
}

/** Everything the page is made of before any click: the HTML, and the data React gets with it. */
export const raw = async (page: Page, path: string) => (await page.request.get(path)).text();
export const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
export const link = (page: Page, name: string | RegExp) => page.getByRole('link', { name, exact: true });
export const title = (page: Page, name: string | RegExp) => expect(page.locator('h1')).toHaveText(name);

/** X says yes at once, as a person of the fixtures. */
export const xIs = (context: BrowserContext, handle: string) =>
  context.route(/\/x\/start\?/, (route) => {
    const next = new URL(route.request().url()).searchParams.get('next')!;
    return route.fulfill({ status: 302, headers: { location: `/x/test-signin?handle=${handle}&next=${encodeURIComponent(next)}` } });
  });

export type Form = { meets: string[]; kind: string; builds: string; needs: string[]; email: string; site?: string; name?: string };
export const FOUNDER: Form = { meets: ['Developers'], kind: 'Startup founder', builds: 'Security', needs: [], email: 'founder@one.example', site: 'one.example', name: 'First name' };
export const PERSON: Form = { meets: ['Online stores'], kind: 'Developer', builds: 'Dev tools', needs: ['Security'], email: 'person@two.example', site: 'two.example', name: 'Second name' };

let n = 0;
/** Nobody here, and addresses the server's mail service has not seen yet. */
export async function clean() {
  await seed(false);
  await db((sql) => sql`truncate kit.intro_people, kit.intro_addresses, kit.intros, kit.intro_emails, kit.intro_returns, kit.intro_told, kit.intro_ai, kit.intro_suggestions restart identity cascade`);
  n++;
  FOUNDER.email = `founder${n}-${process.pid}@one.example`;
  PERSON.email = `person${n}-${process.pid}@two.example`;
}

/** As far as the last question. */
export async function answer(page: Page, f: Form) {
  await page.goto('/intro');
  await title(page, 'Who would you love to meet?');
  for (const m of f.meets) await button(page, m).click();
  await button(page, 'Next').click();
  await title(page, 'Which one are you?');
  await button(page, f.kind).click();
  await title(page, 'What do you build?');
  await button(page, f.builds).click();
  await title(page, 'Anything you need right now?');
  for (const n of f.needs) await button(page, n).click();
  await button(page, f.needs.length ? 'Next' : 'Not right now').click();
}
export async function reach(page: Page, f: Form, named: boolean) {
  if (named) await page.getByLabel('Your name').fill(f.name!);
  await page.getByLabel('Your website').fill(f.site!);
  await page.getByLabel('Your email').fill(f.email);
  await button(page, 'Get an intro').click();
  await title(page, 'Check your email');
}
/** Emails as the test mail page shows them, newest first. It is read in a page of its own. */
export async function mails(page: Page, to: string): Promise<{ subject: string; html: string }[]> {
  const t = await page.context().newPage();
  await t.goto('/test/mail');
  const all = await t.locator('details').evaluateAll((els) => els.map((e) => ({ to: e.querySelector('summary')!.innerText, subject: e.querySelector('b')!.textContent!, html: e.querySelector('iframe')!.srcdoc })));
  await t.close();
  return all.filter((m) => m.to.includes(to));
}
export async function codeFor(page: Page, to: string): Promise<string> {
  let code: string | undefined;
  await expect.poll(async () => (code = (await mails(page, to))[0]?.html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').match(/(?<![#\d])\d{6}(?!\d)/)?.[0])).toBeTruthy();
  return code!;
}
/** The address behind the first button of their newest email with these words in the subject. */
export async function mailLink(page: Page, to: string, subject: RegExp, has = '/test/open?'): Promise<string> {
  let href: string | undefined;
  await expect.poll(async () => (href = [...((await mails(page, to)).find((m) => subject.test(m.subject))?.html ?? '').matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')).find((h) => h.includes(has)))).toBeTruthy();
  return href!;
}
export async function byEmail(page: Page, f: Form) {
  await answer(page, f);
  await button(page, 'Use email instead').click();
  await reach(page, f, true);
  await page.getByLabel('Your six digits').fill(await codeFor(page, f.email));
  await title(page, 'You’re in.');
}
/** Two people who match, written straight to the table: for what comes after the form. */
export const pair = (o: { x?: boolean } = {}) =>
  db(async (sql) => {
    const person = async (f: Form, kind: string, meets: string[], builds: string, needs: string[], x: string | null) => {
      const [r] = await sql`insert into kit.intro_people (x_user_id, name, handle, kind, meets, builds, needs, other, site, email)
        values (${x}, ${f.name!}, ${x ? x.slice(3) : null}, ${kind}, ${meets}, ${builds}, ${needs}, '{}', ${`https://${f.site}`}, ${f.email}) returning id`;
      return Number(r.id);
    };
    return { founder: await person(FOUNDER, 'founders', ['developers'], 'security', [], o.x ? 'fx-maya_builds' : null), person: await person(PERSON, 'developers', ['shops'], 'devtools', ['security'], o.x ? 'fx-devtom' : null) };
  });
export async function match(page: Page) {
  await page.goto('/test');
  await button(page, 'Find matches and ask them').click();
  await expect(page.locator('li', { hasText: 'asked' })).toHaveCount(1);
}
export const code = () => db(async (sql) => (await sql`select code from kit.intros order by id desc limit 1`)[0].code as string);
export const stateOf = () => db(async (sql) => (await sql`select state from kit.intros order by id desc limit 1`)[0].state as string);
/** As someone who typed their code here: unlike a link, that is never in an address. */
export async function typed(page: Page, id: number, email: string) {
  await page.context().clearCookies();
  await page.goto('/docs');
  await page.context().addCookies([{ name: 'kit_intro', value: signLink({ kind: 'typed', personId: id, email }), url: new URL(page.url()).origin, httpOnly: true }]);
}
/** Opens their pages as a link of ours does. */
export async function be(page: Page, id: number, email: string) {
  await page.context().clearCookies();
  await page.goto(`/intro/open?l=${signLink({ kind: 'person', personId: id, email })}`);
}
