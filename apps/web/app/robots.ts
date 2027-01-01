import type { MetadataRoute } from 'next';
import { introsOn } from '../lib/intros/base';
import { siteUrl } from '../lib/site';

export const dynamic = 'force-dynamic';

// SEO tool crawlers that read every page and sell the data. They bring no visitors and keep the
// server awake. Search engines and AI assistants are not on this list.
const SEO_BOTS = [
  'Barkrowler', 'AhrefsBot', 'SemrushBot', 'MJ12bot', 'DotBot', 'BLEXBot', 'DataForSeoBot', 'serpstatbot',
  'SeekportBot', 'AwarioBot', 'ZoominfoBot', 'MauiBot', 'PetalBot', 'Bytespider', 'SEOkicks', 'rogerbot',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/x/', '/api/', '/claim', '/live', '/calls/', '/home', '/admin', '/b/', '/email/', ...(introsOn() ? ['/i/', '/intros', '/intro/open', '/intro/off'] : [])],
      },
      { userAgent: SEO_BOTS, disallow: '/' },
    ],
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
