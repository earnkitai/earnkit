/**
 * Hosts, for the programs write API's link rules: a host's registrable domain and site, the submit
 * platforms a program may send builders to off its own site, the shared hosts where anyone can
 * publish, and whether a submission link is on a curated program's site (linkChecksOut). Pure.
 */

/** Hosts where anyone can publish a page, so a page there never belongs to one program. */
const SHARED_HOSTS = [
  'github.io', 'github.com', 'dorahacks.io', 'questbook.app', 'forms.gle', 'docs.google.com', 'vercel.app', 'netlify.app', 'notion.site',
  'notion.so', 'medium.com', 'mirror.xyz', 'paragraph.xyz', 'substack.com', 'gitbook.io', 'pages.dev', 'x.com', 'twitter.com',
] as const;

/** Public suffixes of more than one label. */
const MULTI_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'ne.jp', 'or.jp', 'co.in', 'co.kr',
  'com.br', 'com.cn', 'com.sg', 'com.mx', 'com.tr', 'co.za', 'com.hk', 'com.tw', 'co.il', 'com.ar', 'co.id', 'com.my', 'com.ph',
]);

/** A hostname as host checks compare it: lowercase, trailing dots stripped ("Base.ORG." is base.org). */
export const normalHost = (host: string): string => host.toLowerCase().replace(/\.+$/, '');

/** A host's registrable domain: its last two labels, or three under a MULTI_SUFFIXES suffix ("co.uk"). */
export function registrableDomain(host: string): string {
  const labels = normalHost(host).split('.');
  const two = labels.slice(-2).join('.');
  return MULTI_SUFFIXES.has(two) ? labels.slice(-3).join('.') : two;
}

/** The submit and form platforms a program may send builders to on another domain than its source (subdomains count). */
export const API_SUBMIT_HOSTS = [
  'docs.google.com', 'forms.gle', 'typeform.com', 'tally.so', 'airtable.com', 'dorahacks.io', 'questbook.app', 'devfolio.co',
  'ethglobal.com', 'hackquest.io', 'buidlbox.io', 'gitcoin.co', 'superteam.fun', 'karmahq.xyz', 'taikai.network', 'akindo.io',
] as const;

/** Domains where anyone can have a site, so sharing the registrable domain never ties two links together. */
const API_SHARED_SITES = [
  ...SHARED_HOSTS,
  'herokuapp.com', 'google.com', 'web.app', 'firebaseapp.com', 'webflow.io', 'framer.website', 'framer.app', 'onrender.com',
  'fly.dev', 'replit.app', 'repl.co', 'wixsite.com', 'carrd.co', 'blogspot.com', 'hashnode.dev', 'azurewebsites.net',
  'amazonaws.com', 'cloudfront.net', 'glitch.me', 'surge.sh', 'wordpress.com', 'gitlab.io', 'workers.dev', 'deno.dev',
  'railway.app', 'myshopify.com', 'bubbleapps.io', 'translate.goog', 'eth.limo', 'dweb.link', 'mypinata.cloud',
] as const;

/** Of those, the hosts where one host name serves many owners by path (github.com/<owner>). */
const API_PATH_OWNED = [
  'github.com', 'x.com', 'twitter.com', 'medium.com', 'notion.so', 'google.com', 'forms.gle', 'dorahacks.io', 'mirror.xyz',
  'paragraph.xyz',
] as const;

const under = (host: string, list: readonly string[]) => list.some((d) => host === d || host.endsWith(`.${d}`));
const onSharedSite = (host: string) => under(normalHost(host), API_SHARED_SITES);
const onPathOwned = (host: string) => under(host, API_PATH_OWNED);

/**
 * Whether a program may send builders to `host` (with `path` when the link has one): the source's
 * registrable domain (on a shared site, the exact host only, never a path-owned one), or an
 * API_SUBMIT_HOSTS platform (docs.google.com only under /forms).
 */
export function apiSubmitHostAllowed(host: string, sourceHost: string, path?: string): boolean {
  const h = normalHost(host);
  const s = normalHost(sourceHost);
  if (registrableDomain(h) === registrableDomain(s)) {
    if (!onSharedSite(registrableDomain(h))) return true;
    if (h === s && !onPathOwned(h)) return true;
  }
  const platform = API_SUBMIT_HOSTS.find((p) => h === p || h.endsWith(`.${p}`));
  if (!platform) return false;
  if (platform === 'docs.google.com' && path !== undefined) return path === '/forms' || path.startsWith('/forms/');
  return true;
}

/** How a problem names the source's site: its exact host on a shared site, else its registrable domain. */
export const sourceSiteName = (sourceHost: string): string =>
  onSharedSite(registrableDomain(sourceHost)) ? normalHost(sourceHost) : registrableDomain(sourceHost);

/** Display names for the platforms a builder knows by name; any other host is named by its domain. */
const PLATFORM_NAMES: Record<string, string> = {
  'forms.gle': 'Google Forms', 'docs.google.com': 'Google Docs', 'google.com': 'Google', 'typeform.com': 'Typeform',
  'tally.so': 'Tally', 'questbook.app': 'Questbook', 'airtable.com': 'Airtable', 'dorahacks.io': 'DoraHacks',
  'devfolio.co': 'Devfolio', 'hackquest.io': 'HackQuest', 'ethglobal.com': 'ETHGlobal', 'buidlbox.io': 'Buidlbox',
  'gitcoin.co': 'Gitcoin', 'superteam.fun': 'Superteam', 'karmahq.xyz': 'Karma GAP',
};

/**
 * Every submit, form, hosting and shared host: a link there never checks out on its own, an anchor
 * there never counts, and an official_url there is refused. Subdomains count.
 */
const LINK_PLATFORMS: readonly string[] = [
  ...new Set<string>([...API_SUBMIT_HOSTS, ...API_SHARED_SITES, 'colosseum.com', 'arena.colosseum.org', 'hackathon.monad.xyz']),
];

/** The platform a host is on, by name (else its platform domain), or null. */
export const linkPlatformName = (host: string): string | null => {
  const h = normalHost(host);
  const hit = LINK_PLATFORMS.filter((d) => h === d || h.endsWith(`.${d}`)).sort((a, b) => b.length - a.length)[0];
  if (!hit) return null;
  return PLATFORM_NAMES[hit] ?? PLATFORM_NAMES[registrableDomain(hit)] ?? hit;
};

/**
 * A two-label "<co|com|org|...>.<2 letters>" domain is treated as a country suffix the list lacks
 * ("co.ke"), so only the exact host matches there.
 */
const looksLikeSuffix = (domain: string) => /^(co|com|org|net|gov|edu|ac|or|ne|go)\.[a-z]{2}$/.test(domain);

/**
 * Whether `host` is on the same site as `site`: the same registrable domain (docs.base.org and
 * base.org; never base.org.evil.com), but on a shared site or a suffix-looking domain only the
 * exact host, and never a host whose owners differ by path.
 */
export function sameSite(host: string, site: string): boolean {
  const h = normalHost(host);
  const s = normalHost(site);
  const domain = registrableDomain(h);
  if (domain !== registrableDomain(s) || !domain.includes('.')) return false;
  if (!onSharedSite(domain) && !looksLikeSuffix(domain) && !MULTI_SUFFIXES.has(domain)) return true;
  return h === s && !onPathOwned(h);
}

/** Whether a host checks out: never on a platform, else on the same site as one of `anchors` (platform anchors never count). */
export const linkChecksOut = (host: string, anchors: readonly string[]): boolean =>
  linkPlatformName(host) === null && anchors.some((a) => linkPlatformName(a) === null && sameSite(host, a));

/** v3.8 G-A: the form hosts in API_SUBMIT_HOSTS (a form is never where a program's own page lives). */
const FORM_HOSTS = new Set<string>(['docs.google.com', 'forms.gle', 'typeform.com', 'tally.so', 'airtable.com']);

/**
 * v3.8 G-A: the platforms organizers publish program pages on (subdomains count): API_SUBMIT_HOSTS without the form
 * hosts, plus Devpost (a program's own subdomain). A page there that blocks EarnKit's reader is still a program's page.
 */
export const PROGRAM_PLATFORMS: readonly string[] = [...API_SUBMIT_HOSTS.filter((h) => !FORM_HOSTS.has(h)), 'devpost.com'];

/** Whether `host` is on a PROGRAM_PLATFORMS platform. */
export const onProgramPlatform = (host: string): boolean => under(normalHost(host), PROGRAM_PLATFORMS);

/**
 * v3.8 G-A: the link shorteners the API expands, each with where its links may land. Only form shorteners: a general
 * shortener (bit.ly) can land anywhere, so it is not expanded and its link is judged as sent.
 */
const SHORT_LINKS: Record<string, (landing: URL) => boolean> = {
  'forms.gle': (u) => normalHost(u.hostname) === 'docs.google.com' && u.pathname.startsWith('/forms/'),
};

/**
 * Whether a link on shortener `short` landing at `landing` lands where it may (true or false), or null when `short` is
 * not a shortener the API expands. Pure.
 */
export function shortLinkLands(short: string, landing: URL): boolean | null {
  const lands = SHORT_LINKS[normalHost(short)];
  if (!lands) return null;
  return landing.protocol === 'https:' && lands(landing);
}

/**
 * v3.9.5: the form hosts whose live form EarnKit reads field by field (lib/v6/form-extract.ts), by the name a reply
 * gives them. Used to find a form link on a program's page and to pick the extractor; it does not change what a catalog
 * write may link (API_SUBMIT_HOSTS).
 */
export const FORM_READ_HOSTS = ['fillout.com', 'tally.so', 'docs.google.com', 'forms.gle', 'typeform.com', 'airtable.com'] as const;
export type FormHostName = 'Fillout' | 'Tally' | 'Google Forms' | 'Typeform' | 'Airtable';

/**
 * The form paths read, each anchored at both ends (review round 2, SF4: an id segment ends the path, so a page's
 * `tally.so/r/real/..;call_track_applied_now` is no form link): Fillout `/t/<id>` (any fillout.com host), Tally
 * `/r/<id>` (also `/embed/<id>`, `/forms/<id>`), Google Forms `/forms/d/[e/]<id>/viewform` on docs.google.com and
 * forms.gle `/<id>` (which `expandShortLink` turns into one), Typeform `<x>.typeform.com/to/<id>`, Airtable
 * `[/app<id>]/shr<id>` (or `/pag<id>/form`).
 */
const FORM_PATHS: [FormHostName, (h: string) => boolean, RegExp][] = [
  ['Fillout', (h) => under(h, ['fillout.com']), /^\/t\/[A-Za-z0-9]+(?=\/?$)/],
  ['Tally', (h) => h === 'tally.so', /^\/(?:r|embed|forms)\/[A-Za-z0-9]+(?=\/?$)/],
  ['Google Forms', (h) => h === 'docs.google.com', /^\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]+\/(?:viewform|formResponse)(?=\/?$)/],
  ['Google Forms', (h) => h === 'forms.gle', /^\/[A-Za-z0-9]+(?=\/?$)/],
  ['Typeform', (h) => under(h, ['typeform.com']), /^\/to\/[A-Za-z0-9]+(?=\/?$)/],
  ['Airtable', (h) => h === 'airtable.com', /^\/(?:app[A-Za-z0-9]+\/)?(?:shr[A-Za-z0-9]+|pag[A-Za-z0-9]+\/form)(?=\/?$)/],
];

/** The form host a link is on, or null (`FORM_PATHS`). Pure. */
export function formHostName(host: string, path: string): FormHostName | null {
  const h = normalHost(host);
  return FORM_PATHS.find(([, on, re]) => on(h) && re.test(path))?.[0] ?? null;
}

/** The form's id path as `FORM_PATHS` reads it (no trailing slash), or null when the link is no form link. Pure. */
export function formIdPath(host: string, path: string): string | null {
  const h = normalHost(host);
  for (const [, on, re] of FORM_PATHS) if (on(h)) {
    const m = re.exec(path);
    if (m) return m[0];
  }
  return null;
}
