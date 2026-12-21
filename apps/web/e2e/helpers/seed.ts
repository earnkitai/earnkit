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

/** Empties the kit tables (test DB only), then optionally inserts SEED. */
export async function seed(withCreators = true): Promise<void> {
  const sql = postgres(url(), { max: 1, onnotice: () => {} });
  try {
    await sql`truncate kit.creators, kit.x_profiles restart identity cascade`;
    if (!withCreators) return;
    for (const c of SEED) {
      await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, avatar_url, topics, price_post, live)
        values (${c.id}, ${c.handle}, ${c.handle.toLowerCase()}, ${c.name}, ${`/fixtures/${c.handle.toLowerCase()}.png`}, ${c.topics}, ${c.price}, ${c.live ?? true})`;
      await sql`insert into kit.x_profiles (x_user_id, handle_lc, typical_reach, fetched_at)
        values (${c.id}, ${c.handle.toLowerCase()}, ${c.reach}, now())`;
    }
  } finally {
    await sql.end();
  }
}
