/**
 * Each page's own share card (L25-6, v6.1.16, Review Focus 13): the canonical and og:url are the same address, and the
 * page's title and description go on the card. Next replaces the layout's openGraph and twitter objects whole, so the
 * card's fixed parts (site name, image) are repeated here. Pure.
 */
import type { Metadata } from 'next';
import { ONE_LINE } from '../../lib/v5/site-copy';
import { CONTACT_EMAIL, HOME_ABOUT, HOME_DESCRIPTION, HOME_HERO, HOME_TITLE, LINKEDIN_URL, X_URL } from '../../lib/v5/home-copy';

export const SITE_URL = 'https://earnkit.com';
/** The home page's title and the card the layout gives every page that sets none (site v1). */
export const SITE_TITLE = HOME_TITLE;
/** The grants landing's title (site v1: the page that was the home page, now at /grants). */
export const GRANTS_TITLE = 'Get funded for what you ship · EarnKit';
type Image = { url: string; width: number; height: number; alt: string };
/** The grant pages' card (the landing at /grants, the programs, the docs, the terms). */
const IMAGE: Image = { url: '/og.png', width: 1200, height: 630, alt: 'EarnKit: Get funded for what you ship.' };
/** The home page's card and the layout's default (site v1): the hero painting, the logo and the hero line. */
export const HOME_IMAGE: Image = { url: '/og-home.jpg', width: 1200, height: 630, alt: 'EarnKit: Earn your first dollar.' };
export const OG_BASE = { siteName: 'EarnKit', type: 'website', locale: 'en_US', images: [IMAGE] } as const;
export const TWITTER_BASE = { site: '@EarnKitAI', creator: '@EarnKitAI', card: 'summary_large_image', images: [{ url: IMAGE.url, alt: IMAGE.alt }] } as const;
/** A card's image in both shapes: Open Graph's (with its size) and X's. */
const cardImages = (i: Image) => ({ og: [{ ...i }], twitter: [{ url: i.url, alt: i.alt }] });

type PageMeta = {
  /** The page's path, "/" for home. */
  path: string;
  /** The page's <title>. */
  title: string;
  /** The page's meta description. */
  description: string;
  /** The card's title, when not the page's title (a guide: "{Title}: {money}"). */
  ogTitle?: string;
  /** The card's description, when not the page's description. */
  ogDescription?: string;
  /** The card's image, when not the grant pages' card (the home page). */
  image?: Image;
};

export function pageMeta(o: PageMeta): Metadata {
  const url = `${SITE_URL}${o.path}`;
  const title = o.ogTitle ?? o.title;
  const description = o.ogDescription ?? o.description;
  const images = cardImages(o.image ?? IMAGE);
  return {
    title: o.title,
    description: o.description,
    alternates: { canonical: url },
    openGraph: { ...OG_BASE, images: images.og, url, title, description },
    twitter: { ...TWITTER_BASE, images: images.twitter, title, description },
  };
}

/**
 * The home page's metadata (site v1): the new promise, the canonical with its closing slash, its own card and an
 * explicit index. Nothing here names a grant, a chain or a price.
 */
export const HOME_METADATA: Metadata = {
  ...pageMeta({ path: '/', title: HOME_TITLE, description: HOME_DESCRIPTION, image: HOME_IMAGE }),
  // On the home page, not the layout: a seller's terms page (/t/<slug>) inherits the layout and must not carry it.
  applicationName: 'EarnKit',
  robots: { index: true, follow: true },
};

/**
 * The layout's metadata (L25-2; site v1: the new direction): the home description and the default card. No canonical
 * and no og:url: each page sets its own through pageMeta, so a page without one (the 404, L25-21) has none. No robots
 * either: indexing is the default, and Next's own noindex on a 404 must stay the page's only robots meta.
 */
export const SITE_METADATA: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: SITE_TITLE,
  description: HOME_DESCRIPTION,
  keywords: ['EarnKit', 'first dollar', 'AI team for founders', 'find an idea', 'build a product', 'first customers'],
  authors: [{ name: 'EarnKit', url: SITE_URL }],
  openGraph: { ...OG_BASE, images: cardImages(HOME_IMAGE).og, title: SITE_TITLE, description: HOME_DESCRIPTION },
  twitter: { ...TWITTER_BASE, images: cardImages(HOME_IMAGE).twitter, title: SITE_TITLE, description: HOME_DESCRIPTION },
};

const ORGANIZATION_ID = `${SITE_URL}/#organization`;

/**
 * The one Organization block, on every page through the layout (SchemaOrg): who EarnKit is, the company behind it and
 * its two accounts. No ratings, prices or results.
 */
export const ORGANIZATION_LD = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  '@id': ORGANIZATION_ID,
  name: 'EarnKit',
  legalName: 'Tokenfi Inc.',
  url: `${SITE_URL}/`,
  logo: `${SITE_URL}/logo.png`,
  slogan: HOME_HERO,
  description: HOME_ABOUT,
  sameAs: [X_URL, LINKEDIN_URL],
  email: CONTACT_EMAIL,
  contactPoint: { '@type': 'ContactPoint', email: CONTACT_EMAIL, contactType: 'customer service' },
} as const;

/** The WebSite block, on the home page only; its publisher is the Organization above. */
export const WEBSITE_LD = {
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  '@id': `${SITE_URL}/#website`,
  name: 'EarnKit',
  url: `${SITE_URL}/`,
  description: HOME_DESCRIPTION,
  inLanguage: 'en',
  publisher: { '@id': ORGANIZATION_ID },
} as const;

/** A JSON-LD block's text, safe inside a script tag: `<` never appears as itself. Pure. */
export const ldText = (o: unknown): string => JSON.stringify(o).replace(/</g, '\\u003c');

/** A guide's card line: the first sentence of the program's description, else the one line. Pure. */
export function firstLine(description: string | null | undefined): string {
  const d = (description ?? '').trim();
  if (!d) return ONE_LINE;
  return d.split(/(?<=[.!?])\s+(?=[A-Z0-9$"'(])/)[0];
}
