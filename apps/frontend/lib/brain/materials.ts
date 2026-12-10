/**
 * Brain v2.2: materials. Five named things a project is sold and applied with: the one-pager, the deck, the website,
 * the demo video and the founder video. A bot makes each once (the founder records his own video from a script) and
 * reports its link with the event `material`. EarnKit keeps the link, its host and the date on the project
 * (`brain_projects.materials`) and nothing else. It never fetches a link.
 *
 * A link is a bot's claim. It is checked for its form only (`linkOf`): https, a public host name, no credentials, no
 * port, plain characters, at most LINK_MAX. The day reply carries the links once, in `materials`, for every order to
 * reuse; the brief names a new one once, with its host, for the founder to open. No yes is needed.
 *
 * One material order a day at most (`materialDue`): the first kind that is missing and needed. A kind whose order
 * has a done result and still no link is asked again after MATERIAL_EVERY_DAYS.
 */
import { scrubSecrets } from '../v5/secrets';
import type { Stage } from './projects';

export const MATERIALS = ['one_pager', 'deck', 'website', 'demo_video', 'founder_video'] as const;
export type MaterialKind = (typeof MATERIALS)[number];
/** The order kinds are asked in. */
export const MATERIAL_ORDER: readonly MaterialKind[] = ['one_pager', 'website', 'deck', 'demo_video', 'founder_video'];
export const LINK_MAX = 150;
export const MATERIAL_EVERY_DAYS = 7;
export const BAD_LINK = `material needs payload.url: an https link to a public host name, with no login, no port and plain characters, at most ${LINK_MAX} characters`;
export const BAD_KIND = `material needs payload.kind: one of ${MATERIALS.join(', ')}`;
export const KILLED_MATERIAL = 'this project is stopped: it takes no material';
export const materialOrder = (kind: MaterialKind): string => `material-${kind}`;

/** A material as kept: the link, its host in lower case, the date it was reported, and the date the brief named it ('' until then). */
export type Material = { url: string; host: string; on: string; said: string };
export type Materials = Partial<Record<MaterialKind, Material>>;

/** Host names that are no public site. */
const PRIVATE_TLD = new Set(['localhost', 'local', 'internal', 'lan', 'home', 'corp', 'test', 'invalid', 'onion']);
/**
 * A link in the one form it is kept in, or null. https only; the host a public name in plain letters (no IP literal
 * in any spelling, no single label, no `xn--` label, no trailing dot); no user or password; no port; only the
 * characters a URL is made of; at most LINK_MAX characters. Nothing is fetched. Pure.
 */
export function linkOf(v: unknown): { url: string; host: string } | null {
  // After the host only letters, digits and `/ . _ ~ % -`: no query, no fragment, no bracket, quote or other mark.
  if (typeof v !== 'string' || v.length > LINK_MAX || !/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9/._~%-]*)?$/.test(v)) return null;
  // A link the secret scrubber would change holds something shaped like a key: refused, not stored in part.
  const scrubbed = scrubSecrets(v);
  if (scrubbed.removed > 0 || scrubbed.value !== v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '') return null;
  // The host as written, so no spelling the parser would rewrite (an integer, hex or short IP) gets through.
  const written = /^https:\/\/([^/?#]*)/.exec(v)![1].toLowerCase();
  const host = u.hostname.toLowerCase();
  if (written !== host) return null;
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((l) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l) || l.startsWith('xn--'))) return null;
  const tld = labels.at(-1)!;
  if (!/^[a-z]{2,24}$/.test(tld) || PRIVATE_TLD.has(tld)) return null;
  const url = `https://${host}${v.slice('https://'.length + written.length)}`;
  return { url, host };
}

/**
 * The kind today's material order asks for, or null: the first that is needed, has no link and was not reported done
 * in the last MATERIAL_EVERY_DAYS. The one-pager and the website once the offer is set; the deck when grant programs
 * fit; the demo video when they fit and something is built; the founder video after the first verified payment. Pure.
 */
export function materialDue(f: { stage: Stage; offerSet: boolean; payments: number; grantsFit: boolean; have: ReadonlySet<string>; doneDaysAgo: Readonly<Record<string, number>> }): MaterialKind | null {
  const needed: Record<MaterialKind, boolean> = {
    one_pager: f.offerSet,
    website: f.offerSet,
    deck: f.grantsFit,
    demo_video: f.grantsFit && ['build', 'sell', 'deliver'].includes(f.stage),
    founder_video: f.payments >= 1,
  };
  return MATERIAL_ORDER.find((k) => needed[k] && !f.have.has(k) && !((f.doneDaysAgo[materialOrder(k)] ?? Infinity) < MATERIAL_EVERY_DAYS)) ?? null;
}

/** The links of the day reply: kind to link, in the order of MATERIALS. Undefined when there is none. Pure. */
export function linksOf(m: Materials | null | undefined): Partial<Record<MaterialKind, string>> | undefined {
  const out = Object.fromEntries(MATERIALS.filter((k) => m?.[k]).map((k) => [k, m![k]!.url]));
  return Object.keys(out).length > 0 ? out : undefined;
}
/** The materials the brief names as new on `today`, each with its link for the founder to open: not named yet, or named today. Pure. */
export const newOn = (m: Materials | null | undefined, today: string): { kind: MaterialKind; host: string; link: string }[] =>
  MATERIALS.filter((k) => m?.[k] && (m[k]!.said === '' || m[k]!.said === today)).map((k) => ({ kind: k, host: m![k]!.host, link: m![k]!.url }));
/**
 * Which links an order carries in its facts: only the ones its work uses. A first message points at the one-pager
 * (the payment and terms links are in the order already); a post at the website and the demo; an application may
 * need any of them.
 */
export const MATERIALS_FOR = { sell: ['one_pager'], content: ['website', 'demo_video'], grants: MATERIALS } as const satisfies Record<string, readonly MaterialKind[]>;
/** The links of `kinds` out of the kept ones, or undefined when there is none. Pure. */
export function linksFor(m: Partial<Record<MaterialKind, string>> | undefined, kinds: readonly MaterialKind[]): Partial<Record<MaterialKind, string>> | undefined {
  const out = Object.fromEntries(kinds.filter((k) => m?.[k]).map((k) => [k, m![k]]));
  return Object.keys(out).length > 0 ? out : undefined;
}
