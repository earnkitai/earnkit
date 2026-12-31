import type { MetadataRoute } from 'next';
import { sql } from '../lib/db';
import { introsOn } from '../lib/intros/base';
import { siteUrl } from '../lib/site';

export const dynamic = 'force-dynamic';

type Page = { path: string; priority: number; changeFrequency: 'daily' | 'weekly' | 'monthly' };
const pages = (): Page[] => [
  { path: '/', priority: 1, changeFrequency: 'weekly' },
  ...(introsOn() ? INTROS : CALLS),
  { path: '/creators', priority: 0.7, changeFrequency: 'daily' },
  { path: '/docs', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/brand', priority: 0.4, changeFrequency: 'monthly' },
  { path: '/terms', priority: 0.2, changeFrequency: 'monthly' },
  { path: '/privacy', priority: 0.2, changeFrequency: 'monthly' },
];

const INTROS: Page[] = [{ path: '/intro', priority: 0.9, changeFrequency: 'monthly' }, { path: '/creators/join', priority: 0.6, changeFrequency: 'monthly' }];
const CALLS: Page[] = [{ path: '/creators/join', priority: 0.8, changeFrequency: 'monthly' }, { path: '/people', priority: 0.5, changeFrequency: 'daily' }];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = siteUrl();
  const out: MetadataRoute.Sitemap = pages().map((s) => ({
    url: `${site}${s.path === '/' ? '' : s.path}`,
    changeFrequency: s.changeFrequency,
    priority: s.priority,
  }));
  try {
    const rows = await sql`select handle, updated_at from kit.creators where live and handle_lc not like '~%' order by updated_at desc limit 50000`;
    for (const r of rows) {
      out.push({
        url: `${site}/@${encodeURIComponent(r.handle as string)}`,
        lastModified: new Date(r.updated_at as string),
        changeFrequency: 'weekly',
        priority: 0.8,
      });
    }
  } catch (e) {
    // Static pages still go out if the database is down.
    console.error(`sitemap: ${e instanceof Error ? e.message : 'creators query failed'}`);
  }
  return out;
}
