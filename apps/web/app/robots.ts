import type { MetadataRoute } from 'next';
import { introsOn } from '../lib/intros/base';
import { siteUrl } from '../lib/site';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/x/', '/api/', '/claim', '/live', '/calls/', '/home', '/admin', '/b/', '/email/', ...(introsOn() ? ['/i/', '/intros', '/intro/open', '/intro/off'] : [])],
    },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
