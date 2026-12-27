import postgres from 'postgres';
import { isTestDb } from '../../lib/test-db-url';

const url = () => {
  const u = process.env.DATABASE_URL;
  if (!isTestDb(u)) throw new Error('e2e seed needs DATABASE_URL on a local earnkit_test database');
  return u as string;
};

export type SeedCreator = {
  id: string;
  handle: string;
  name: string;
  topics: string[];
  reach: number;
  price: number;
  live?: boolean;
};

export const SEED: SeedCreator[] = [
  { id: 'e2e1', handle: 'devtom', name: 'Tom Reyes', topics: ['Dev tools'], reach: 42000, price: 210 },
  { id: 'e2e2', handle: 'maya_builds', name: 'Maya Chen', topics: ['AI'], reach: 38200, price: 180 },
  { id: 'e2e3', handle: 'ana_ships', name: 'Ana Lima', topics: ['Crypto'], reach: 19500, price: 95 },
  { id: 'e2e4', handle: 'samokoro', name: 'Sam Okoro', topics: ['Startups'], reach: 61700, price: 320 },
  { id: 'e2e5', handle: 'leapark', name: 'Lea Park', topics: ['Design'], reach: 27300, price: 140 },
  { id: 'e2e6', handle: 'ravi_ai', name: 'Ravi Shah', topics: ['AI'], reach: 12800, price: 70 },
  { id: 'e2e7', handle: 'hidden_one', name: 'Not Live', topics: ['AI'], reach: 9000, price: 50, live: false },
];

// new_voice (lib/x/fixture.ts) is never seeded: a public X account not on EarnKit, for offers to anyone (v7.3).

/** The e2e server runs on the default chain, Base Sepolia (KIT_CHAIN unset): seeded bookings are on it. */
export const E2E_CHAIN_ID = 84532;

/** Empties the kit tables (test DB only), then optionally inserts SEED. */
export async function seed(withCreators = true): Promise<void> {
  const sql = postgres(url(), { max: 1, onnotice: () => {} });
  try {
    // notifications key on the X id (no foreign key), so they are emptied too.
    await sql`truncate kit.creators, kit.x_profiles, kit.notifications, kit.operator_txs restart identity cascade`;
    if (!withCreators) return;
    for (const c of SEED) {
      await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, avatar_url, topics, price_post, price_video, price_podcast, live)
        values (${c.id}, ${c.handle}, ${c.handle.toLowerCase()}, ${c.name}, ${`/fixtures/${c.handle.toLowerCase()}.png`}, ${c.topics}, ${c.price}, ${c.price * 3}, ${Math.round((c.price * 1.67) / 10) * 10}, ${c.live ?? true})`;
      await sql`insert into kit.x_profiles (x_user_id, handle_lc, typical_reach, fetched_at)
        values (${c.id}, ${c.handle.toLowerCase()}, ${c.reach}, now())`;
    }
  } finally {
    await sql.end();
  }
}

/**
 * The founder already had a booking reach funded, so their next one pays the 10% fee (the first is free:
 * owner amendment 2026-12-21). Inserts a released booking of theirs with another seeded creator.
 */
export async function spendFreeBooking(founderHandle: string, creatorHandle = 'ana_ships'): Promise<void> {
  const sql = postgres(url(), { max: 1, onnotice: () => {} });
  try {
    // The founder as test sign-in makes them (x id fx-<handle>), holding the handle like upsertCreatorFromX does.
    const lc = founderHandle.toLowerCase();
    await sql`update kit.creators set handle_lc = '~' || x_user_id where handle_lc = ${lc} and x_user_id <> ${`fx-${founderHandle}`}`;
    await sql`insert into kit.creators (x_user_id, handle, handle_lc, name) values (${`fx-${founderHandle}`}, ${founderHandle}, ${lc}, ${founderHandle})
      on conflict (x_user_id) do nothing`;
    await sql`
      insert into kit.bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, fee_waived, state, salt, funded_at, released_at, closed_at)
      select ${E2E_CHAIN_ID}, 'spentfree2', c.id, f.id, 'post', 'Earlier booking', 9500, 0, 9500, true, 'released', '1', now() - interval '20 days', now() - interval '10 days', now() - interval '10 days'
      from kit.creators c, kit.creators f where c.handle_lc = ${creatorHandle} and f.x_user_id = ${`fx-${founderHandle}`}`;
  } finally {
    await sql.end();
  }
}
