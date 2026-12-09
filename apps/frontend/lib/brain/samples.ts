/**
 * Brain v2.0: the registry of real replies the budget and copy tests measure. Each entry makes the reply texts of one
 * budget by running the real code against the test database: one text per call, as the MCP server sends it (compact
 * JSON). A task that adds a reply adds its entry at the end. Used by tests only.
 */
import { randomInt } from 'node:crypto';
import { sql } from '../v5/db';
import { mcpInstructions, mcpListTools } from '../v5/fixtures/mcp-call';
import type { BudgetName } from './budget';
import { day } from './day';
import { newPaymentTag, type Stage } from './projects';

export type Sample = () => Promise<string[]>;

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
  first_offer: { customer: 'Solo founders with a working product and no paying customer yet.' },
};

/** A founder and one project at `stage`, entered 20 days before `now`, with `columns` set on it. */
export async function seedProject(stage: Stage, columns: Record<string, unknown> = {}, now: Date = SAMPLE_NOW): Promise<Seeded> {
  const db = sql();
  const n = randomInt(1, 2_000_000_000);
  const [b] = await db`INSERT INTO builders (github_id, login) VALUES (${n}, ${'brain-sample-' + n}) RETURNING id`;
  const { first_offer, ...plain } = columns;
  const row = { builder_id: b.id, slug: `sample-${n}`, payment_tag: newPaymentTag(), stage, stage_entered_at: ago(20, now), idea_raw: 'A bot team for solo founders', ...plain, ...(first_offer === undefined ? {} : { first_offer: db.json(first_offer as never) }) };
  const [p] = await db`INSERT INTO brain_projects ${db(row as never)} RETURNING id, slug, payment_tag`;
  return { builderId: b.id as number, id: p.id as string, slug: p.slug as string, tag: p.payment_tag as string };
}
export const seedEvent = (p: Seeded, type: string, payload: Record<string, unknown> = {}, more: { state?: string; key?: string; at?: Date; channel?: string; source?: string } = {}) =>
  sql()`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
        VALUES (${p.id}, ${type}, ${more.key ?? null}, ${more.state ?? 'done'}, ${more.source ?? 'trusted'}, ${more.channel ?? null}, ${sql().json(payload as never)}, ${more.at ?? ago(1)})`;
export const seedMoney = (p: Seeded, status: 'verified' | 'verified_test' | 'stated', amount: number, more: { id?: string; at?: Date; currency?: string; reversed?: string } = {}) =>
  sql()`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, reversed, created_at)
        VALUES (${p.id}, ${status === 'stated' ? null : (more.id ?? `ch_SAMPLE_${randomInt(1, 2_000_000_000)}`)}, 'payment', ${amount}, ${more.currency ?? 'usd'}, ${status === 'stated' ? null : status === 'verified'},
                ${status}, ${status === 'verified' && !more.reversed}, ${more.reversed ?? null}, ${more.at ?? ago(4)})`;
/** A done send to `who`, drafted on `day` and sent `daysAgo` days before `now`. */
export const seedSend = (p: Seeded, who: string, daysAgo: number, more: { kind?: string; state?: string; day?: string; now?: Date } = {}) => {
  const at = ago(daysAgo, more.now ?? SAMPLE_NOW);
  const state = more.state ?? 'done';
  return seedEvent(p, 'send', { recipient: who, kind: more.kind ?? 'first', ...(more.day ? { day: more.day } : {}), ...(state === 'done' ? { done_at: at.toISOString() } : {}) }, { state, key: `send-${who}-${more.kind ?? 'first'}-${randomInt(1, 2_000_000_000)}`, at, channel: 'x_dm' });
};
export const seedResult = (p: Seeded, order: string, more: { day?: string | null; status?: string; outcome?: string; at?: Date; role?: string } = {}) =>
  sql()`INSERT INTO brain_runs (project_id, role, step_id, status, outcome, day, finished_at, created_at)
        VALUES (${p.id}, ${more.role ?? 'cto'}, ${order}, ${more.status ?? 'done'}, ${more.outcome ?? more.status ?? 'done'}, ${more.day ?? null}, ${more.at ?? ago(1)}, ${more.at ?? ago(1)})`;
export const seedDay = (p: Seeded, date: string, more: { orders?: unknown[]; drafts?: number; sent?: boolean; usage?: number; closed?: boolean } = {}) =>
  sql()`INSERT INTO brain_days (project_id, day, served_at, closed_at, orders, usage_start, usage_end, drafts, batch_sent_at)
        VALUES (${p.id}, ${date}::date, ${new Date(`${date}T04:00:00Z`)}, ${more.closed === false ? null : new Date(`${date}T12:00:00Z`)}, ${sql().json((more.orders ?? []) as never)},
                ${more.usage ?? null}, ${more.usage ?? null}, ${more.drafts ?? 0}, ${more.sent ? new Date(`${date}T06:00:00Z`) : null})`;

/**
 * The plan's example: a build-stage project on a normal sell day. Ready to sell, 2 verified live payments and 1
 * test payment, both buyers welcomed, yesterday's batch of 15 sent (14 sent, 1 skipped), 6 people due a follow-up,
 * the build plan done.
 */
export async function seedSteady(): Promise<Seeded> {
  const p = await seedProject('build', { ...SAMPLE_OFFER, first_send_at: ago(12), review_at: ago(-18) });
  await seedEvent(p, 'legal_review_logged', {}, { at: ago(13) });
  await seedMoney(p, 'verified_test', 4900, { at: ago(14) });
  await seedMoney(p, 'verified', 4900, { at: ago(4) });
  await seedMoney(p, 'verified', 4900, { at: ago(4) });
  await seedMoney(p, 'stated', 99900);
  await seedResult(p, 'build-cto-plan', { at: ago(10) });
  await seedResult(p, 'sell-welcome', { at: ago(3), role: 'chief' });
  for (const who of ['asha_builds', 'devkiran', 'mlopez_io', 'tomhsu', 'nadia_codes', 'peterw']) await seedSend(p, who, 4);
  await seedDay(p, '2026-12-15', { drafts: 15, sent: true, usage: 36, orders: [{ id: 'sell-first', lane: 'sell', role: 'growth', max: 15 }] });
  for (let i = 0; i < 14; i++) await seedSend(p, `buyer_${i}`, 1, { day: '2026-12-15' });
  await seedSend(p, 'buyer_skipped', 1, { day: '2026-12-15', state: 'failed' });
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
const ctx = (p: Seeded, now: Date = SAMPLE_NOW) => ({ builderId: p.builderId, installationId: 1, now });
const text = (reply: unknown): string => JSON.stringify(reply);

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
  record_read: async () => [text(await day(ctx(await seedRecord()), { read: 'record' }))],
};
