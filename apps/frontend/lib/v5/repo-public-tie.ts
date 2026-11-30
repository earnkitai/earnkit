/**
 * v3.8 G-B B: the public signals that tie a builder to a GitHub repo when the contributor list does not, so EarnKit
 * never asks for a GitHub sign-in it could have done without. Read with the GitHub helpers under the read's budget,
 * cached per repo and person in `repo_ties` (a tie for TIE_DAYS, none found for NONE_DAYS); a failed or rate-limited
 * read is not cached and reads as no tie (fails closed). The signals, cheapest first:
 *
 * - `committer`: GitHub lists commits in the repo authored by the login (`/repos/{repo}/commits?author=`), which a
 *   contributor list of 100, or one that has not caught up, can miss.
 * - `member`: the login is a public member of the owning organization (`/orgs/{org}/public_members/{login}`), read
 *   whether or not EarnKit has the repo cached (before, an uncached repo skipped this check).
 * - `linked`: the owner's GitHub profile links the builder: its blog, bio or the repo's homepage names
 *   github.com/{login} or the login's own site (the blog on their GitHub profile), or its X account is the builder's
 *   verified X handle.
 *
 * Who the builder is: their GitHub login (signed in), else a GitHub login from their record whose GitHub profile names
 * their verified X handle (an X-only sign-in), else nobody, and no signal is read.
 */
import { sql } from './db';
import { GitHubError, gh, isPublicMember, readBudget } from './github';
import { registrableDomain } from './submit-hosts';

type Fetch = typeof fetch;

/** The tie a public signal shows; null for none. */
export type PublicTie = 'committer' | 'member' | 'linked' | null;

/** Who to tie: the signed-in GitHub login, the verified X handle, and GitHub logins the builder's record names. */
export type TieWho = { login: string | null; x: string | null; claimed: string[] };

export const TIE_DAYS = 7;
export const NONE_DAYS = 1;
const DAY = 86_400_000;

/** A failed read (rate limit, timeout, 5xx): not cached, never a tie. `why`: the status and rate-limit left, for the log. */
class Unread extends Error {
  constructor(readonly why: string) {
    super('repo tie: GitHub read failed');
  }
}

/** What a failed GitHub read was, for the log line (no URL, no credentials). Pure. */
const whyOf = (err: unknown): string =>
  err instanceof GitHubError ? `status ${err.status ?? 'none'}, rate limit left ${err.remaining ?? 'unknown'}` : err instanceof Error ? err.name : typeof err;

type Profile = { login: string; type: string | null; blog: string | null; bio: string | null; twitter: string | null };

async function profileOf(login: string, f: Fetch, signal: AbortSignal): Promise<Profile | null> {
  try {
    const u = await gh<Record<string, unknown>>(`/users/${encodeURIComponent(login)}`, undefined, f, signal);
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    return { login: str(u.login) ?? login, type: str(u.type), blog: str(u.blog), bio: str(u.bio), twitter: str(u.twitter_username) };
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null;
    throw new Unread(whyOf(err));
  }
}

/** Hosts many people share, so linking one is no tie. */
const SHARED_HOSTS = new Set(['github.com', 'github.io', 'x.com', 'twitter.com', 'linkedin.com', 'medium.com', 'substack.com', 'vercel.app', 'netlify.app', 'notion.site', 'linktr.ee', 'google.com', 'youtube.com']);

/** The registrable domain of a profile's blog link, or null for none or a shared host. Pure. */
export function siteDomain(link: string | null): string | null {
  if (!link) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`).hostname.toLowerCase();
    const d = registrableDomain(host);
    return d && !SHARED_HOSTS.has(d) ? d : null;
  } catch {
    return null;
  }
}

/** Domains named in a free text (a bio, a homepage). Pure. */
const domainsIn = (text: string | null): Set<string> =>
  new Set([...(text ?? '').matchAll(/\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi)].map((m) => siteDomain(m[1])).filter((d): d is string => d !== null));

/**
 * Whether the owner's profile (or the repo's homepage) links `login`: github.com/{login}, the login's own site, or
 * the X handle `x`. Pure.
 */
export function ownerLinks(owner: Profile, homepage: string | null, me: Profile | null, login: string | null, x: string | null): boolean {
  const text = [owner.blog, owner.bio, homepage].filter(Boolean).join(' ').toLowerCase();
  if (login && new RegExp(`github\\.com/${login.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(text)) return true;
  const mine = siteDomain(me?.blog ?? null);
  if (mine && domainsIn(text).has(mine)) return true;
  return Boolean(x && owner.twitter && owner.twitter.toLowerCase() === x.toLowerCase().replace(/^@/, ''));
}

/** The public tie of one GitHub login to `repo` ("owner/name"), reading at most three GitHub paths. */
async function loginTie(repo: string, login: string, x: string | null, homepage: string | null, f: Fetch, signal: AbortSignal): Promise<PublicTie> {
  const [owner] = repo.split('/');
  let commits: unknown;
  try {
    commits = await gh<unknown>(`/repos/${repo}/commits?author=${encodeURIComponent(login)}&per_page=1`, undefined, f, signal);
  } catch (err) {
    // 409 is an empty repo, 404 a private or missing one: no commits by anyone, so no tie by commits.
    if (!(err instanceof GitHubError && (err.status === 404 || err.status === 409))) throw new Unread(whyOf(err));
  }
  if (Array.isArray(commits) && commits.length > 0) return 'committer';
  const member = await isPublicMember(owner, login, { fetch: f, signal });
  if (member === null) throw new Unread('org membership read failed');
  if (member) return 'member';
  const ownerProfile = await profileOf(owner, f, signal);
  if (!ownerProfile) return null;
  return ownerLinks(ownerProfile, homepage, await profileOf(login, f, signal), login, x) ? 'linked' : null;
}

/** The cache key of a person: the login, else the X handle. */
const whoKey = (who: TieWho): string | null => (who.login ? who.login.toLowerCase() : who.x ? `x:${who.x.toLowerCase().replace(/^@/, '')}` : null);

/** The cached tie: undefined when there is none or it is past its days. */
async function cached(repo: string, key: string, now: Date): Promise<PublicTie | undefined> {
  const [r] = await sql()<{ tie: string | null; checked_at: Date }[]>`SELECT tie, checked_at FROM repo_ties WHERE repo = ${repo} AND who = ${key}`;
  if (!r) return undefined;
  const days = r.tie ? TIE_DAYS : NONE_DAYS;
  return now.getTime() - r.checked_at.getTime() <= days * DAY ? (r.tie as PublicTie) : undefined;
}

/**
 * The builder's public tie to `repo` ("owner/name", lower-case), cached; null when no public signal shows one or a read
 * failed. `noFetch`: the cache only.
 */
export async function publicTie(repo: string, who: TieWho, deps: { gh?: Fetch; homepage?: string | null; noFetch?: boolean; now?: Date } = {}): Promise<PublicTie> {
  const key = whoKey(who);
  if (!key) return null;
  const now = deps.now ?? new Date();
  const hit = await cached(repo, key, now);
  if (hit !== undefined || deps.noFetch) return hit ?? null;
  const f = deps.gh ?? fetch;
  const signal = readBudget();
  try {
    let tie: PublicTie = null;
    if (who.login) tie = await loginTie(repo, who.login, who.x, deps.homepage ?? null, f, signal);
    else if (who.x) {
      // An X-only sign-in: a login from the record counts only when its GitHub profile names the verified X handle.
      const x = who.x.replace(/^@/, '').toLowerCase();
      for (const c of [...new Set(who.claimed.map((l) => l.toLowerCase()))].slice(0, 3)) {
        const p = await profileOf(c, f, signal);
        if (p?.twitter?.toLowerCase() !== x) continue;
        tie = c === repo.split('/')[0] ? 'linked' : await loginTie(repo, c, who.x, deps.homepage ?? null, f, signal);
        if (tie) break;
      }
      if (!tie) {
        const owner = await profileOf(repo.split('/')[0], f, signal);
        if (owner && ownerLinks(owner, deps.homepage ?? null, null, null, who.x)) tie = 'linked';
      }
    }
    await sql()`INSERT INTO repo_ties (repo, who, tie, checked_at) VALUES (${repo}, ${key}, ${tie}, ${now})
      ON CONFLICT (repo, who) DO UPDATE SET tie = EXCLUDED.tie, checked_at = EXCLUDED.checked_at`;
    return tie;
  } catch (err) {
    // v3.8 G-B I A: a failed read was silent, so a rate-limited GitHub (60 an hour per IP without GITHUB_TOKEN) looked
    // like "no tie". One line names the repo and why; the next call reads again.
    if (err instanceof Unread) {
      console.warn(`[repo-tie] GitHub read failed for ${repo} (${err.why}; ${process.env.GITHUB_TOKEN ? 'authenticated' : 'unauthenticated'}); no tie, not cached`);
      return null;
    }
    throw err;
  }
}
