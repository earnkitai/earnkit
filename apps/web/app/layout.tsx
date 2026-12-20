import type { Metadata } from 'next';
import { Inter, Unbounded } from 'next/font/google';
import { JsonLd } from './ui/JsonLd';
import { LINKEDIN_URL, SITE_CARD_ALT, SITE_CARD_SIZE, X_URL, siteUrl } from '../lib/site';
import './globals.css';
import './content.css';

const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-inter', display: 'swap' });
const unbounded = Unbounded({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-unbounded', display: 'swap' });

const SITE_IMAGE = (url: string) => ({ url, width: SITE_CARD_SIZE.width, height: SITE_CARD_SIZE.height, alt: SITE_CARD_ALT });
const DESCRIPTION = 'See what a post from you is worth, then get booked for it.';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: 'EarnKit: Know your worth', template: '%s · EarnKit' },
  description: DESCRIPTION,
  applicationName: 'EarnKit',
  // './' resolves against each page's own path, so every page gets its own canonical.
  alternates: { canonical: './' },
  // Explicit so every page keeps the site card; a page's own title would otherwise drop the file-based image.
  openGraph: { type: 'website', siteName: 'EarnKit', url: './', description: DESCRIPTION, images: [SITE_IMAGE('/opengraph-image')] },
  twitter: { card: 'summary_large_image', site: '@EarnKitAI', description: DESCRIPTION, images: [SITE_IMAGE('/twitter-image')] },
};

function siteJsonLd() {
  const url = siteUrl();
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${url}/#organization`,
        name: 'EarnKit',
        url,
        logo: `${url}/brand/earnkit-mark-ink-512.png`,
        sameAs: [X_URL, LINKEDIN_URL],
      },
      {
        '@type': 'WebSite',
        '@id': `${url}/#website`,
        name: 'EarnKit',
        url,
        description: DESCRIPTION,
        publisher: { '@id': `${url}/#organization` },
      },
    ],
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${unbounded.variable}`}>
      <body>
        <JsonLd data={siteJsonLd()} />
        {children}
      </body>
    </html>
  );
}
