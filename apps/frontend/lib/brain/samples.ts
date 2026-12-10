/**
 * Brain v2.0: the registry of real replies the budget and copy tests measure. Each entry makes the reply texts of one
 * budget by running the real code against the test database: one text per call, as the MCP server sends it (compact
 * JSON). A task that adds a reply adds its entry at the end. Used by tests only.
 */
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { mcpInstructions, mcpListTools } from '../v5/fixtures/mcp-call';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';
import type { BudgetName } from './budget';
import { GAP_MAX, MONEY_MAX, NAME_MAX } from './grants';
import { KIT, KIT_NEXT, LINK_MAX, MATERIALS } from './materials';
import { day } from './day';
import { newPaymentTag, type Stage } from './projects';
import type { Rec } from './record';
import { report } from './report';
import type { ReadOptions } from './stripe-read';

export type Sample = () => Promise<string[]>;
/** The lanes of Brain v2.2. A test of the older lanes reads a day through `coreOrders`, so a new lane's order is not its subject. */
export const NEW_LANES: readonly string[] = ['materials', 'content', 'grants'];
export const coreOrders = <T extends { lane?: string }>(orders: readonly T[] | undefined): T[] => (orders ?? []).filter((o) => !NEW_LANES.includes(o.lane ?? ''));

/** Wednesday 2026-12-16, 10:30 in Asia/Kolkata. */
export const SAMPLE_NOW = new Date('2026-12-16T05:00:00Z');
const DAY_MS = 86_400_000;
const ago = (days: number, from: Date = SAMPLE_NOW): Date => new Date(from.getTime() - days * DAY_MS);
export type Seeded = { builderId: number; id: string; slug: string; tag: string };
/** The offer of the plan's example: every field the terms page needs, and the customer line. */
export const SAMPLE_OFFER = {
  product_name: 'EarnKit bot team',
  promise: 'A bot team set up on your idea in 7 days, with your first 15 messages a day drafted.',
  price_cents: 4900,
  currency: 'usd',
  delivery_days: 7,
  payment_link_url: 'https://buy.stripe.com/aEU00x7yd3fK9Zm5kl',
  seller_legal_name: 'Sample Seller Ltd',
  seller_country: 'India',
  seller_contact: 'founder@example.com',
  governing_law: 'India',
};
/** Brain v2.3: a record as a founder would confirm it. */
export const SAMPLE_RECORD: Rec = {
  name: 'Asha Rao',
  about: 'Solo founder. Built and sold two developer tools before this one.',
  company: 'EarnKit sets up a bot team that runs a one person company day by day.',
  idea: 'A bot team for solo founders that drafts the day and leaves the founder only the taps.',
  buyers: ['Solo founders with a working product and no paying customer yet.'],
};
/** A record at its fullest: every text at its longest, 600 characters in all. */
const long = (text: string, n: number) => text.padEnd(n, ' longer').slice(0, n).trim().padEnd(n, 'r');
export const LONG_RECORD: Rec = { name: long('Asha Rao', 60), about: long('Solo founder.', 120), company: long('EarnKit runs a company.', 120), idea: long('A bot team for solo founders.', 160), buyers: [long('Solo founders with no sales.', 100), long('Small studios.', 40)] };
/** The four sales links (the kit, then the deck and the contract) as a project keeps them, under `tag` so no two projects hold one link. */
export const kitLinks = (long = false, tag = 'kit') => Object.fromEntries([...KIT, ...KIT_NEXT].map((k) => [k, { url: long ? `https://docs.example.com/${tag}/${k}/`.padEnd(LINK_MAX, 'a') : `https://example.com/${tag}/${k}`, host: long ? 'docs.example.com' : 'example.com', on: '2026-12-10', said: '2026-12-10' }]));
/** `rec` as a project keeps it once the founder confirmed it. */
export const confirmed = (rec: Rec = SAMPLE_RECORD, on = '2026-11-26') => ({ confirmed: { rec, on } });

/** A founder and one project at `stage`, entered 20 days before `now`, with `columns` set on it. Its record is confirmed and its sales kit complete unless `columns.record` or `columns.materials` says otherwise (`{}` for none). */
export async function seedProject(stage: Stage, columns: Record<string, unknown> = {}, now: Date = SAMPLE_NOW): Promise<Seeded> {
  const db = sql();
  const n = randomInt(1, 2_000_000_000);
  const [b] = await db`INSERT INTO builders (github_id, login) VALUES (${n}, ${'brain-sample-' + n}) RETURNING id`;
  const { record = confirmed(), materials = kitLinks(false, `p${n}`), ...plain } = columns;
  const row = { builder_id: b.id, slug: `sample-${n}`, payment_tag: newPaymentTag(), stage, stage_entered_at: ago(20, now), idea_raw: 'A bot team for solo founders', ...plain, record: db.json(record as never), materials: db.json(materials as never) };
  const [p] = await db`INSERT INTO brain_projects ${db(row as never)} RETURNING id, slug, payment_tag`;
  return { builderId: b.id as number, id: p.id as string, slug: p.slug as string, tag: p.payment_tag as string };
}
export const seedEvent = (p: Seeded, type: string, payload: Record<string, unknown> = {}, more: { state?: string; key?: string; at?: Date; channel?: string; source?: string } = {}) =>
  sql()`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
        VALUES (${p.id}, ${type}, ${more.key ?? null}, ${more.state ?? 'done'}, ${more.source ?? 'trusted'}, ${more.channel ?? null}, ${sql().json(payload as never)}, ${more.at ?? ago(1)})`;
export const seedMoney = (p: Seeded, status: 'verified' | 'verified_test', amount: number, more: { id?: string; at?: Date; currency?: string; reversed?: string } = {}) =>
  sql()`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, reversed, created_at)
        VALUES (${p.id}, ${more.id ?? `ch_SAMPLE_${randomInt(1, 2_000_000_000)}`}, 'payment', ${amount}, ${more.currency ?? 'usd'}, ${status === 'verified'},
                ${status}, ${status === 'verified' && !more.reversed}, ${more.reversed ?? null}, ${more.at ?? ago(4)})`;
/** A send to `who`, drafted on `day` and sent `daysAgo` days before `now`. A done first message also puts the person on the list as sent. */
export const seedSend = async (p: Seeded, who: string, daysAgo: number, more: { kind?: string; state?: string; day?: string; now?: Date } = {}) => {
  const at = ago(daysAgo, more.now ?? SAMPLE_NOW);
  const state = more.state ?? 'done';
  const kind = more.kind ?? 'first';
  await seedEvent(p, 'send', { recipient: who, kind, ...(more.day ? { day: more.day } : {}), ...(state === 'done' ? { done_at: at.toISOString() } : {}) }, { state, key: `send-${who}-${kind}-${randomInt(1, 2_000_000_000)}`, at, channel: 'x_dm' });
  if (state === 'done' && kind === 'first')
    await sql()`INSERT INTO brain_people (builder_id, project_id, person, status, channel, sent_at, created_at) VALUES (${p.builderId}, ${p.id}, ${who}, 'sent', 'x_dm', ${at}, ${at})
                ON CONFLICT (project_id, person) DO UPDATE SET sent_at = COALESCE(brain_people.sent_at, EXCLUDED.sent_at), status = 'sent'`;
};
/** `n` people the founder approved in an earlier report: `person_<from>` onward, warm, on X. */
export const seedApproved = (p: Seeded, n: number, from = 0) => sql()`
  INSERT INTO brain_people (builder_id, project_id, person, status, channel, source, known, why, suggested_on, shown_on, approved_call, approved_at, created_at)
  SELECT ${p.builderId}, ${p.id}, 'person_' || i, 'approved', 'x_dm', 'x', 'warm', 'Asked about this last month.', '2026-12-14', '2026-12-15', 'seeded', ${ago(1)}, ${ago(2)}
  FROM generate_series(${from}::int, ${from + n - 1}::int) AS i ON CONFLICT (project_id, person) DO NOTHING`;
/** A person on the project's list. `skipped`: the founder skipped them. */
export const seedPerson = (p: Seeded, who: string, more: { status?: string; channel?: string; source?: string | null; known?: string | null; why?: string; shown?: string | null; skipped?: boolean; sentDaysAgo?: number; now?: Date; projectId?: string } = {}) => {
  const status = more.status ?? 'suggested';
  const sent = ['sent', 'replied', 'call', 'paid'].includes(status) || more.sentDaysAgo !== undefined ? ago(more.sentDaysAgo ?? 1, more.now ?? SAMPLE_NOW) : null;
  return sql()`
    INSERT INTO brain_people (builder_id, project_id, person, status, channel, source, known, why, suggested_on, shown_on, approved_call, approved_at, sent_at, replied_at, call_at, skipped_at)
    VALUES (${p.builderId}, ${more.projectId ?? p.id}, ${who}, ${status}, ${more.channel ?? 'x_dm'}, ${more.source === undefined ? 'x' : more.source}, ${more.known === undefined ? 'warm' : more.known}, ${more.why ?? 'Asked about this last month.'},
            '2026-12-14', ${more.shown === undefined ? '2026-12-15' : more.shown}, ${status === 'suggested' ? null : 'seeded'}, ${status === 'suggested' ? null : ago(1)}, ${sent},
            ${['replied', 'call'].includes(status) ? ago(0.5) : null}, ${status === 'call' ? ago(0.5) : null}, ${more.skipped ? ago(1) : null})
    ON CONFLICT (project_id, person) DO UPDATE SET skipped_at = COALESCE(brain_people.skipped_at, EXCLUDED.skipped_at)`;
};
export const seedResult = (p: Seeded, order: string, more: { day?: string | null; status?: string; outcome?: string; at?: Date; role?: string } = {}) =>
  sql()`INSERT INTO brain_runs (project_id, role, step_id, status, outcome, day, finished_at, created_at)
        VALUES (${p.id}, ${more.role ?? 'cto'}, ${order}, ${more.status ?? 'done'}, ${more.outcome ?? more.status ?? 'done'}, ${more.day ?? null}, ${more.at ?? ago(1)}, ${more.at ?? ago(1)})`;
/** A served day. `sent`: its batch was tapped with a key sent. `tapped`: tapped, every key skipped. It also marks the `day` call on the project. */
export const seedDay = async (p: Seeded, date: string, more: { orders?: unknown[]; drafts?: number; sent?: boolean; tapped?: boolean; usage?: number; closed?: boolean } = {}) => {
  const tap = more.sent || more.tapped ? new Date(`${date}T06:00:00Z`) : null;
  await sql()`INSERT INTO brain_days (project_id, day, served_at, closed_at, orders, usage_start, usage_end, drafts, batch_sent_at, batch_tapped_at)
        VALUES (${p.id}, ${date}::date, ${new Date(`${date}T04:00:00Z`)}, ${more.closed === false ? null : new Date(`${date}T12:00:00Z`)}, ${sql().json((more.orders ?? []) as never)},
                ${more.usage ?? null}, ${more.usage ?? null}, ${more.drafts ?? 0}, ${more.sent ? tap : null}, ${tap})`;
  await sql()`UPDATE brain_projects SET day_called_at = GREATEST(day_called_at, ${new Date(`${date}T04:00:00Z`)}) WHERE id = ${p.id}`;
};
/** The founder's yes for `gate`, as a tap in an earlier report stored it. */
export const seedYes = (p: Seeded, gate: string, at: Date = ago(1)) => seedEvent(p, 'founder_yes', { gate, quote: 'Yes.', call: 'seeded' }, { at });

/**
 * The plan's example: a build-stage project on a normal sell day. Ready to sell, 2 verified live payments and 1
 * test payment, both buyers welcomed, yesterday's batch of 15 sent (14 sent, 1 skipped), 6 people due a follow-up,
 * the build plan done.
 */
export async function seedSteady(): Promise<Seeded> {
  const p = await seedProject('build', { ...SAMPLE_OFFER, first_send_at: ago(12), review_at: ago(-18) });
  // The grant record has no project, and the brief said so on an earlier day: the Grants lane is quiet here.
  await sql()`UPDATE brain_projects SET grants = ${sql().json({ off: 'no_project', said: '2026-12-01' } as never)} WHERE id = ${p.id}`;
  await seedEvent(p, 'legal_review_logged', {}, { at: ago(13) });
  await seedMoney(p, 'verified_test', 4900, { at: ago(14) });
  await seedMoney(p, 'verified', 4900, { at: ago(4) });
  await seedMoney(p, 'verified', 4900, { at: ago(4) });
  await seedResult(p, 'build-cto-plan', { at: ago(10) });
  await seedResult(p, 'sell-welcome', { at: ago(3), role: 'chief' });
  for (const who of ['asha_builds', 'devkiran', 'mlopez_io', 'tomhsu', 'nadia_codes', 'peterw']) await seedSend(p, who, 4);
  await seedDay(p, '2026-12-15', { drafts: 15, sent: true, usage: 36, orders: [{ id: 'sell-first', lane: 'sell', role: 'growth', max: 15 }] });
  for (let i = 0; i < 14; i++) await seedSend(p, `buyer_${i}`, 1, { day: '2026-12-15' });
  await seedSend(p, 'buyer_skipped', 1, { day: '2026-12-15', state: 'failed' });
  // Brain v2.1: the people the founder approved, waiting for a first message. The buyers of yesterday's batch
  // were reported as replied, so a reply may be drafted for them.
  await seedApproved(p, 40);
  await sql()`UPDATE brain_people SET status = 'replied', replied_at = sent_at, replied_call = 'seeded' WHERE project_id = ${p.id} AND person LIKE 'buyer%'`;
  return p;
}
/** A validate-stage project on its first day: the offer is set, the payment link is not tested, two terms fields are missing. */
export async function seedSetup(): Promise<Seeded> {
  const { governing_law: _law, seller_country: _country, ...offer } = SAMPLE_OFFER;
  void _law;
  void _country;
  return seedProject('validate', offer);
}
/** A long record: 200 sends done, 30 payments, 30 served days, 12 gates. */
export async function seedRecord(): Promise<Seeded> {
  const p = await seedProject('sell', { ...SAMPLE_OFFER, first_send_at: ago(40) });
  await seedEvent(p, 'legal_review_logged', {}, { at: ago(41) });
  for (let i = 0; i < 12; i++) await seedEvent(p, 'founder_yes', { gate: `gate_${i}`, quote: 'yes' });
  await sql()`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
              SELECT ${p.id}, 'send', 'rec-' || i, 'done', 'trusted', 'x_dm', jsonb_build_object('recipient', 'person_' || i, 'kind', 'first'), ${ago(5)} FROM generate_series(1, 200) AS i`;
  for (let i = 0; i < 30; i++) await seedMoney(p, 'verified', 4900, { at: ago(i + 1) });
  for (let i = 1; i <= 30; i++) await seedDay(p, new Date(SAMPLE_NOW.getTime() - i * DAY_MS).toISOString().slice(0, 10), { drafts: 15, sent: true, usage: 40, orders: [{ id: 'sell-first', lane: 'sell', role: 'growth', max: 15 }] });
  return p;
}
/** Why lines as Growth writes them: one line on the fit and how the founder knows the person. */
const WHYS = [
  'Replied to your launch post. Runs a two person studio with no paying customer yet.',
  'Mutual follow since 2024. Shipped an agent tool last month and asked how to price it.',
  'Met at Devconnect. Building a wallet plugin alone, said selling is the hard part.',
  'Former teammate. Left to start a data product, has users and no revenue.',
  'Comments on your threads weekly. Solo founder, product live, zero sales.',
];
/** The steady day with 14 suggested people waiting for the founder's answer: as many as the day's budget has room for are shown, the rest are counted. */
export async function seedPeopleDay(): Promise<Seeded> {
  const p = await seedSteady();
  const names = ['ritika_ships', 'devkiran_x', 'marco_io', 'tomhsu_dev', 'linkedin.com/in/nadia-rahman', 'linkedin.com/in/peter-wu-42', 'sam@northwind.example', 'ira@lumen.example', 'cold_carl', 'cold_dana', 'cold_eli', 'cold_fay', 'cold_gus', 'cold_hal'];
  for (const [i, who] of names.entries()) {
    const source = who.includes('@') ? 'email' : who.startsWith('linkedin') ? 'linkedin' : 'x';
    await seedPerson(p, who, { known: who.startsWith('cold') ? 'cold' : 'warm', source, channel: source === 'x' ? 'x_dm' : source, why: WHYS[i % WHYS.length], shown: null });
  }
  await seedPerson(p, 'mira@harbor.example', { source: 'inbound', channel: 'email', why: 'Wrote in yesterday asking what the 7 day setup includes.', shown: null });
  return p;
}
/**
 * The worst record with a people list: 20 suggested, 5 skipped and 75 in the active statuses, most under values of
 * the longest size a person may have. The named people are cut by characters before they reach 60.
 */
export async function seedPeopleRecord(): Promise<Seeded> {
  const p = await seedRecord();
  for (let i = 0; i < 20; i++) await seedPerson(p, `waiting_${i}`, { shown: null });
  for (let i = 0; i < 5; i++) await seedPerson(p, `skipped_${i}`, { skipped: true });
  await seedApproved(p, 15);
  for (let i = 0; i < 6; i++) await seedPerson(p, `drafted_${i}`, { status: 'drafted' });
  const long = (what: string, i: number) => `linkedin.com/in/${what}-${'n'.repeat(60 - 16 - what.length - 1 - String(i).length - 1)}-${i}`;
  for (let i = 0; i < 30; i++) await seedPerson(p, long('reached', i), { status: 'sent' });
  for (let i = 0; i < 14; i++) await seedPerson(p, long('replied', i), { status: 'replied' });
  for (let i = 0; i < 6; i++) await seedPerson(p, long('call', i), { status: 'call' });
  await sql()`UPDATE brain_projects SET people_off = '{"linkedin":""}'::jsonb WHERE id = ${p.id}`;
  const money = await sql()<{ id: string }[]>`SELECT id FROM brain_money WHERE project_id = ${p.id} AND status = 'verified' ORDER BY id LIMIT 4`;
  for (const [i, m] of money.entries()) {
    await seedPerson(p, `buyer${i}@example.com`, { status: 'sent', channel: 'email', source: 'email' });
    await sql()`UPDATE brain_people SET status = 'paid', money_id = ${m.id} WHERE project_id = ${p.id} AND person = ${`buyer${i}@example.com`}`;
  }
  return p;
}
/**
 * Brain v2.2: the three new lanes on `p`. Three open catalog programs of this run's own kept from a search made
 * today, the four sales links, and a shipped note. `worst`: every text at its longest and a new material to name.
 */
export async function seedLanes(p: Seeded, worst = false): Promise<{ programs: string[] }> {
  const fill = (text: string, max: number) => (worst ? text.padEnd(max, ' longer').slice(0, max).trim() : text);
  const programs = [
    { id: `sample-grants-a-${p.id}`, name: fill('Base Builder Grants', NAME_MAX), money: fill('Up to $5,000', MONEY_MAX), closes: '2026-12-20' },
    { id: `sample-grants-b-${p.id}`, name: fill('Arc Launch Fund', NAME_MAX), money: fill('$10,000 to $25,000', MONEY_MAX), gap: fill('a public demo link', GAP_MAX) },
    { id: `sample-grants-c-${p.id}`, name: fill('Tempo Credits', NAME_MAX), money: fill('$2,000 in credits', MONEY_MAX), ...(worst ? { closes: '2027-01-15', gap: fill('a deck', GAP_MAX) } : {}) },
  ];
  for (const g of programs) await upsertProgram(programFixture({ id: g.id, title: g.name }), 'file', ago(1));
  const kit = kitLinks(worst);
  const materials = { ...kit, website: { ...kit.website, on: '2026-12-12', said: worst ? '' : '2026-12-12' } };
  await sql()`UPDATE brain_projects SET grants = ${sql().json({ on: '2026-12-16', tried: '2026-12-16', programs } as never)}, materials = ${sql().json(materials as never)} WHERE id = ${p.id}`;
  if (worst) await sql()`UPDATE brain_projects SET record = ${sql().json(confirmed(LONG_RECORD) as never)} WHERE id = ${p.id}`;
  await sql()`UPDATE brain_runs SET note = ${fill('Shipped the onboarding page and the payment page.', 200)} WHERE project_id = ${p.id} AND step_id = 'build-ship'`;
  return { programs: programs.map((g) => g.id) };
}
/** The record at its fullest: the people record with the longest record, six materials, 25 applications and 30 days of posts. */
export async function seedLanesRecord(): Promise<Seeded> {
  const p = await seedPeopleRecord();
  await sql()`UPDATE brain_projects SET record = ${sql().json(confirmed(LONG_RECORD) as never)} WHERE id = ${p.id}`;
  const materials = Object.fromEntries(MATERIALS.map((k) => [k, { url: `https://docs.example.com/${k}/`.padEnd(LINK_MAX, 'a'), host: 'docs.example.com', on: '2026-12-10', said: '2026-12-10' }]));
  await sql()`UPDATE brain_projects SET materials = ${sql().json(materials as never)} WHERE id = ${p.id}`;
  for (let i = 0; i < 25; i++) await seedEvent(p, 'send', { kind: 'application', program: `sample-program-${'n'.repeat(40)}-${i}`, day: '2026-12-10' }, { key: `app-${i}`, state: i < 22 ? 'done' : 'intended' });
  for (let i = 1; i <= 30; i++) {
    const on = new Date(SAMPLE_NOW.getTime() - i * DAY_MS).toISOString().slice(0, 10);
    await seedEvent(p, 'send', { kind: 'post', day: on, ...(i % 7 === 0 ? { skipped: true } : {}) }, { key: `post-${i}`, state: i % 7 === 0 ? 'failed' : 'done', channel: 'x' });
    await seedEvent(p, 'send', { kind: 'comment', day: on }, { key: `comment-${i}`, state: 'done', channel: 'linkedin' });
  }
  return p;
}
/** Brain v2.3: a project in intake whose record, at its longest, was proposed yesterday and waits for the founder's yes. */
export const seedProposed = () => seedProject('intake', { record: { proposed: { rec: LONG_RECORD, call: 'seeded', on: '2026-12-15' } } });
/**
 * Brain v2.3: a day held by the kit. A validate project that is ready to sell, with the longest record, approved and
 * suggested people waiting and no kit link: two material orders, no first-message order, and the brief's line.
 */
export async function seedKitDay(): Promise<Seeded> {
  const p = await seedProject('validate', { ...SAMPLE_OFFER, record: confirmed(LONG_RECORD), materials: {} });
  await seedEvent(p, 'legal_review_logged', {}, { at: ago(13) });
  await seedMoney(p, 'verified_test', 4900, { at: ago(14) });
  await seedApproved(p, 15);
  for (const [i, why] of WHYS.entries()) await seedPerson(p, `waiting_${i}`, { why, shown: null });
  return p;
}
const ctx = (p: Seeded, now: Date = SAMPLE_NOW) => ({ builderId: p.builderId, installationId: 1, now });
const text = (reply: unknown): string => JSON.stringify(reply);

/** `first` first messages to the approved people `person_<from>` onward, and `other` replies to the people `buyer_<i>` who were sent a message. */
const draftsOf = (prefix: string, first: number, other = 0, from = 0) => [
  ...Array.from({ length: first }, (_, i) => ({ key: `${prefix}-f${i}`, person: `@person_${from + i}`, channel: 'x_dm', kind: 'first' })),
  ...Array.from({ length: other }, (_, i) => ({ key: `${prefix}-r${i}`, person: `@buyer_${i}`, channel: 'email', kind: 'reply' })),
];
type Reply = Record<string, unknown> & { orders?: { id: string }[] };
/** The steady day in its three calls: day, the report with results and drafts, the report with the taps. */
export async function steadyDay(): Promise<{ p: Seeded; replies: Reply[] }> {
  const p = await seedSteady();
  const c = ctx(p);
  const d = (await day(c, { usage_pct: 41 })) as Reply;
  const drafts = draftsOf('s', 15, 10);
  const work = (await report(c, { key: 'work', usage_pct: 44, results: d.orders!.map((o) => ({ order: o.id, outcome: 'done', note: 'Done.' })), drafts })) as Reply;
  const taps = (await report(ctx(p, new Date(SAMPLE_NOW.getTime() + 3_600_000)), { key: 'taps', taps: [{ gate: 'batch', quote: 'Sent all but one.', sent: drafts.slice(1).map((x) => x.key), skipped: [drafts[0].key] }] })) as Reply;
  return { p, replies: [d, work, taps] };
}

const STRIPE_DIR = join(process.cwd(), 'apps', 'frontend', 'lib', 'brain', 'fixtures', 'stripe');
/** Made-up words, not keys. */
const JOURNEY_KEYS = { STRIPE_SECRET_KEY: 'fixture-test-mode-key-value-7f3a', STRIPE_LIVE_SECRET_KEY: 'fixture-live-mode-key-value-9c1d' };
/**
 * A stand-in for Stripe for one journey: the test and the live charge fixtures under ids of this run's own, tagged
 * for `tag()`, each served to the key of its mode only. Nothing else exists there.
 */
function journeyStripe(ids: { test: string; live: string }, tag: () => string): ReadOptions {
  const body = (file: string, id: string): string => {
    const charge = JSON.parse(readFileSync(join(STRIPE_DIR, file), 'utf8')) as Record<string, unknown>;
    return JSON.stringify({ ...charge, id, metadata: { earnkit_project: tag() } });
  };
  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const id = String(input).split('/').at(-1);
    const auth = new Headers(init?.headers).get('authorization');
    const ok = (text: string) => new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
    if (id === ids.test && auth === `Bearer ${JOURNEY_KEYS.STRIPE_SECRET_KEY}`) return ok(body('charge-test-succeeded.json', id));
    if (id === ids.live && auth === `Bearer ${JOURNEY_KEYS.STRIPE_LIVE_SECRET_KEY}`) return ok(body('charge-live-succeeded.json', id));
    return new Response('{"error":{"code":"resource_missing"}}', { status: 404 });
  }) as typeof fetch;
  return { fetch: fetchFake, env: JOURNEY_KEYS };
}

/**
 * Idea to the first verified payment, over four dates, every call the real tool against Stripe fixtures:
 * date 1 the idea as a note, the record proposed, shown and confirmed; date 2 the three checks, the founder's taps and
 * then the offer; date 3 the payment link, its test payment and Growth's first suggested people; date 4 the brief
 * shows the people, the founder approves them and sends the batch, the first live payment and the person it is from;
 * then the record read.
 */
export async function journey(): Promise<{ builderId: number; slug: string; replies: Reply[] }> {
  const db = sql();
  const n = randomInt(1, 2_000_000_000);
  const [b] = await db`INSERT INTO builders (github_id, login) VALUES (${n}, ${'brain-journey-' + n}) RETURNING id`;
  const builderId = b.id as number;
  const ids = { test: `ch_FAKE_test_journey_${n}`, live: `ch_FAKE_live_journey_${n}` };
  let tag = '';
  const stripe = journeyStripe(ids, () => tag);
  const on = (date: number, hours = 0) => ({ builderId, installationId: 1, now: new Date(SAMPLE_NOW.getTime() + date * DAY_MS + hours * 3_600_000), stripe });
  const replies: Reply[] = [];
  const say = async (r: Promise<unknown>): Promise<Reply> => {
    const reply = (await r) as Reply;
    replies.push(reply);
    return reply;
  };
  const done = (d: Reply) => d.orders!.map((o) => ({ order: o.id, outcome: 'done' }));
  const offer = SAMPLE_OFFER;

  // Date 1: the idea, kept as a note. The one order is the record: Chief proposes it, day shows it, the founder confirms.
  const d0 = await say(day(on(-1), { idea: 'A bot team for solo founders', usage_pct: 3 }));
  await say(report(on(-1, 1), { results: done(d0), events: [{ type: 'record_set', payload: SAMPLE_RECORD }] }));
  const asked = await say(day(on(-1, 2), {}));
  await say(report(on(-1, 3), { taps: [{ gate: 'record', id: (asked as { brief?: { record_proposed?: { id: string } } }).brief!.record_proposed!.id, quote: 'Yes, that is me and the company.' }] }));
  // Date 2: the three checks and the offer card, with the founder's two yeses.
  const d1 = await say(day(on(0), { usage_pct: 5 }));
  const slug = (d1.project as { slug: string }).slug;
  tag = (await db`SELECT payment_tag FROM brain_projects WHERE builder_id = ${builderId}`)[0].payment_tag as string;
  await say(report(on(0, 1), {
    usage_pct: 9, results: done(d1),
    taps: [{ gate: 'first_offer', quote: 'Yes, that offer.' }, { gate: 'legal_review', quote: 'Read it. Fine.' }, { gate: 'intake>validate', quote: 'Go.' }],
  }));
  // What the taps allow goes in the next report.
  await say(report(on(0, 2), {
    events: [{ type: 'offer_set', payload: { ...offer, product_name: 'Founder bot team' } }, { type: 'legal_review_logged', payload: { note: 'Read by the founder.' } }, { type: 'stage_change', payload: { to: 'validate' } }],
  }));
  // Date 3: the payment link, proved with a test payment. Growth suggests the first people. The kit is ordered.
  const d2 = await say(day(on(1), { usage_pct: 12 }));
  const people = Array.from({ length: 20 }, (_, i) => ({ person: `@person_${i}`, channel: 'x_dm', source: 'x', known: i < 12 ? 'warm' : 'cold', why: 'Follows the founder and runs a product with no paying customer yet.' }));
  // The sales kit is made the same day: the one-pager and the website. No first message is ordered before both exist.
  const kit = KIT.map((kind) => ({ type: 'material', payload: { kind, url: `https://example.com/${slug}/${kind}` } }));
  await say(report(on(1, 1), { results: done(d2), people, events: [{ type: 'payment_reported', payload: { stripe_id: ids.test } }, ...kit] }));
  // Date 4: the brief shows the suggested people and Growth drafts a first message for each. The founder approves
  // and sends in one answer; Chief reports it in two reports: who he approved, then the batch he sent, with the
  // first live payment and who it is from.
  const d3 = await say(day(on(2), { usage_pct: 15 }));
  const shown = Object.values((d3.brief as { people: { suggested: Record<string, { person: string }[]> } }).people.suggested).flat();
  const first = shown.map((x, i) => ({ key: `a-f${i}`, person: x.person, channel: 'x_dm', kind: 'first' }));
  await say(report(on(2, 1), { usage_pct: 18, results: done(d3), drafts: first }));
  await say(report(on(2, 3), { taps: [{ gate: 'people', quote: 'Yes to all.', approved: shown.map((x) => x.person) }] }));
  await say(report(on(2, 3.1), {
    taps: [{ gate: 'batch', quote: 'Sent.', sent: first.map((x) => x.key) }],
    events: [{ type: 'payment_reported', payload: { stripe_id: ids.live } }, { type: 'person_status', payload: { person: 'person_3', status: 'paid', stripe_id: ids.live } }],
  }));
  await say(day(on(2, 4), { read: 'record' }));
  return { builderId, slug, replies };
}

export const SAMPLES: Partial<Record<BudgetName, Sample>> = {
  day: async () => [text(await day(ctx(await seedSteady()), { usage_pct: 41 }))],
  setup_day: async () => [text(await day(ctx(await seedSetup()), { usage_pct: 5 }))],
  nothing_due: async () => {
    const p = await seedSteady();
    await seedDay(p, '2026-12-16', { orders: [{ id: 'build-ship', lane: 'build', role: 'cto' }] });
    return [text(await day(ctx(p), { usage_pct: 44 }))];
  },
  tool_list: async () => {
    const c = { installationId: 1, builderId: null, scope: 'brain' as const };
    return [text({ instructions: await mcpInstructions(c), tools: await mcpListTools(c) })];
  },
  report: async () => [text((await steadyDay()).replies[1])],
  steady_day: async () => (await steadyDay()).replies.map(text),
  idea_to_first_payment: async () => (await journey()).replies.map(text),
  record_read: async () => [text(await day(ctx(await seedRecord()), { read: 'record' }))],
  lanes_day: async () => {
    const p = await seedSteady();
    await seedLanes(p);
    return [text(await day(ctx(p), { usage_pct: 41 }))];
  },
  lanes_day_worst: async () => {
    const p = await seedPeopleDay();
    await seedLanes(p, true);
    return [text(await day(ctx(p), { usage_pct: 41 }))];
  },
  lanes_record: async () => [text(await day(ctx(await seedLanesRecord()), { read: 'record' }))],
  people_day: async () => [text(await day(ctx(await seedPeopleDay()), { usage_pct: 41 }))],
  people_record: async () => [text(await day(ctx(await seedPeopleRecord()), { read: 'record' }))],
  record_day: async () => [text(await day(ctx(await seedProposed()), { usage_pct: 5 }))],
  kit_day: async () => [text(await day(ctx(await seedKitDay()), { usage_pct: 20 }))],
};
