import { MetadataRoute } from 'next';
import { listListedPrograms } from '../lib/v5/programs';
import { flagOn } from '../lib/v5/flags';

const SITE = 'https://earnkit.com';

/** Read at request time: the program guides come from the database. */
export const dynamic = 'force-dynamic';

/**
 * Site v1: the home page first, then the grants landing (the old home page), the programs, the docs (the guide at /docs, the grant
 * tool's install docs at /grants/docs) and the legal pages. /privacy is listed only while the `form` flag serves it (it is a 404 with the flag off).
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages: MetadataRoute.Sitemap = [
    { url: `${SITE}/`, lastModified: new Date(), changeFrequency: 'weekly', priority: 1 },
    { url: `${SITE}/grants`, changeFrequency: 'daily', priority: 0.8 },
    { url: `${SITE}/programs`, changeFrequency: 'daily', priority: 0.8 },
    { url: `${SITE}/docs`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${SITE}/grants/docs`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${SITE}/terms`, changeFrequency: 'monthly', priority: 0.3 },
    ...(flagOn('form') ? [{ url: `${SITE}/privacy`, changeFrequency: 'monthly' as const, priority: 0.3 }] : []),
  ];
  try {
    for (const p of await listListedPrograms()) pages.push({ url: `${SITE}/programs/${p.id}`, changeFrequency: 'daily', priority: 0.7 });
  } catch (err) {
    console.error('[sitemap] programs', (err as { name?: string } | null)?.name ?? 'unknown');
  }
  return pages;
}
