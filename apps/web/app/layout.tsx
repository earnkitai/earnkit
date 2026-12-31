import type { Metadata } from 'next';
import { Inter, Unbounded } from 'next/font/google';
import { connection } from 'next/server';
import { JsonLd } from './ui/JsonLd';
import { INTROS_SITE } from '../lib/front/meta';
import { introsOn } from '../lib/intros/base';
import { LINKEDIN_URL, SITE_CARD_ALT, SITE_CARD_SIZE, X_URL, siteUrl } from '../lib/site';
import './globals.css';
import './content.css';

const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-inter', display: 'swap' });
const unbounded = Unbounded({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-unbounded', display: 'swap' });

type Site = { title: string; description: string; card: string; twitterCard: string; alt: string };
/** What every page says of EarnKit when it says nothing else. */
const CREATORS_SITE: Site = { title: 'EarnKit: Get your launch seen on X', description: "Pay creators on X to post about what you've built. You pay only after they say yes.", card: '/opengraph-image', twitterCard: '/twitter-image', alt: SITE_CARD_ALT };
const siteNow = (): Site => (introsOn() ? INTROS_SITE : CREATORS_SITE);
const image = (url: string, alt: string) => ({ url, width: SITE_CARD_SIZE.width, height: SITE_CARD_SIZE.height, alt });

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { title, description, card, twitterCard, alt } = siteNow();
  return {
    metadataBase: new URL(siteUrl()),
    title: { default: title, template: '%s · EarnKit' },
    description,
    applicationName: 'EarnKit',
    // './' resolves against each page's own path, so every page gets its own canonical.
    alternates: { canonical: './' },
    // Explicit so every page keeps the site card; a page's own title would otherwise drop the file-based image.
    openGraph: { type: 'website', siteName: 'EarnKit', url: './', description, images: [image(card, alt)] },
    twitter: { card: 'summary_large_image', site: '@EarnKitAI', description, images: [image(twitterCard, alt)] },
  };
}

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
        description: siteNow().description,
        publisher: { '@id': `${url}/#organization` },
      },
    ],
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en" className={`${inter.variable} ${unbounded.variable}`}>
      <body>
        <JsonLd data={siteJsonLd()} />
        {children}
      </body>
    </html>
  );
}
