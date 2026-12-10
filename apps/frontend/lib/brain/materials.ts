/**
 * Brain v2.2: materials. Named things a project is sold and applied with. A bot makes each once (the founder records
 * his own video from a script) and reports its link with the event `material`. EarnKit keeps the link, its host and
 * the date on the project (`brain_projects.materials`) and nothing else. It never fetches a link.
 *
 * A link is a bot's claim. It is checked for its form only (`linkOf`): https, a public host name, no credentials, no
 * port, plain characters, at most LINK_MAX. The brief names a new one once, with its host, for the founder to open.
 *
 * Brain v2.3, the kit: the one-pager and the website are the sales kit (KIT). One rule: no first message before
 * both have a link (`kitMissing`). While one is missing, each missing kind has its order every day, before Sell,
 * and the brief says what is missing (`kitLine`). Once the kit is complete one material is asked for a day
 * (`nextDue`): the deck, then the contract, then a video by need, again after MATERIAL_EVERY_DAYS. One link is
 * kept for one kind of a project; nothing another project holds is ever read.
 */
import { scrubSecrets } from '../v5/secrets';
import type { Stage } from './projects';

export const MATERIALS = ['one_pager', 'website', 'deck', 'contract', 'demo_video', 'founder_video'] as const;
export type MaterialKind = (typeof MATERIALS)[number];
/** Brain v2.3: the sales kit. Every kind of it has a link before the first message to anyone. */
export const KIT = ['one_pager', 'website'] as const satisfies readonly MaterialKind[];
/** Asked for next, one a day, once the kit is complete. They do not hold a first message. */
export const KIT_NEXT = ['deck', 'contract'] as const satisfies readonly MaterialKind[];
const KIT_NAMES: Record<(typeof KIT)[number], string> = { one_pager: 'the one-pager', website: 'the page' };
export const NO_KIT = `no first message before the sales kit is ready: ${KIT.join(', ')} each need a link, reported as the event material`;
export const LINK_MAX = 150;
export const MATERIAL_EVERY_DAYS = 7;
export const BAD_LINK = `material needs payload.url: an https link to a public host name, with no login, no port and plain characters, at most ${LINK_MAX} characters`;
export const BAD_KIND = `material needs payload.kind: one of ${MATERIALS.join(', ')}`;
export const KILLED_MATERIAL = 'this project is stopped: it takes no material';
export const LINK_USED = 'this link is already kept for another kind: each material has its own link';
export const MATERIAL_STATE = 'a material or a record is reported once it exists: no state other than done';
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

/** The kit kinds with no link yet, in the order of KIT. Pure. */
export const kitMissing = (m: Materials | null | undefined): (typeof KIT)[number][] => KIT.filter((k) => !m?.[k]);
/** The brief's one line while the kit is incomplete, or undefined. Pure. */
export function kitLine(missing: readonly (typeof KIT)[number][]): string | undefined {
  if (missing.length === 0) return undefined;
  const names = missing.map((k) => KIT_NAMES[k]);
  return `No outreach yet: ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`} ${names.length === 1 ? 'is' : 'are'} not ready.`;
}
/**
 * The one material today's order asks for once the kit is complete, or null. First the deck, then the contract: each
 * every day until it has a link. Then a video, when it is needed, has no link and was not reported done in the last
 * MATERIAL_EVERY_DAYS: the demo video when grant programs fit and something is built; the founder video after the
 * first verified payment. Pure.
 */
export function nextDue(f: { stage: Stage; payments: number; grantsFit: boolean; have: ReadonlySet<string>; doneDaysAgo: Readonly<Record<string, number>> }): MaterialKind | null {
  const next = KIT_NEXT.find((k) => !f.have.has(k));
  if (next) return next;
  const needed = { demo_video: f.grantsFit && ['build', 'sell', 'deliver'].includes(f.stage), founder_video: f.payments >= 1 } as const;
  return (['demo_video', 'founder_video'] as const).find((k) => needed[k] && !f.have.has(k) && !((f.doneDaysAgo[materialOrder(k)] ?? Infinity) < MATERIAL_EVERY_DAYS)) ?? null;
}

/** The links of the day reply (`links`, once, on a reply with an order that sells, posts or applies): kind to link, in the order of MATERIALS. Bots' claims. Undefined when there is none. Pure. */
export function linksOf(m: Materials | null | undefined): Partial<Record<MaterialKind, string>> | undefined {
  const out = Object.fromEntries(MATERIALS.filter((k) => m?.[k]).map((k) => [k, m![k]!.url]));
  return Object.keys(out).length > 0 ? out : undefined;
}
/** The materials the brief names as new on `today`, each with its host: not named yet, or named today. The link is in the reply's `links`. Pure. */
export const newOn = (m: Materials | null | undefined, today: string): { kind: MaterialKind; host: string }[] =>
  MATERIALS.filter((k) => m?.[k] && (m[k]!.said === '' || m[k]!.said === today)).map((k) => ({ kind: k, host: m![k]!.host }));
