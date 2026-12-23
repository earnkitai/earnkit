import type { XProvider, XUserProfile, XPost, XTweet, XTweetRef } from './provider'
import { now as clockNow } from '../clock'

type Fx = { name: string; bio: string; reach: number; posts?: number; protected?: boolean; verified?: boolean }

// Photos are local files (public/fixtures, scripts/fixture-avatars.mts), never an external host.
// few_posts has none so the initial fallback stays covered.
const FIXTURES: Record<string, Fx> = {
  maya_builds: { name: 'Maya Chen', bio: 'Building AI agents and LLM tools. Shipping every week.', reach: 38200 },
  devtom: { name: 'Tom Reyes', bio: 'Developer tools, SDK and API design. Open source.', reach: 42000, verified: true },
  ana_ships: { name: 'Ana Lima', bio: 'Product design, UI and UX. Figma every day.', reach: 19500 },
  samokoro: { name: 'Sam Okoro', bio: 'Startups, founder, crypto and onchain builder.', reach: 61700 },
  leapark: { name: 'Lea Park', bio: 'Writing about products and people.', reach: 27300 },
  ravi_ai: { name: 'Ravi Shah', bio: 'Machine learning and AI research notes.', reach: 12800 },
  // 500 followers (reach / 4), not verified: the founder a min-1000 creator turns away.
  small_founder: { name: 'Small Founder', bio: 'Just starting.', reach: 2000 },
  few_posts: { name: 'Few Posts', bio: 'New here.', reach: 5000, posts: 3 },
  locked_acct: { name: 'Locked Account', bio: 'Private.', reach: 5000, protected: true },
  // Public, 20 posts, never seeded (not on EarnKit): the founder's offer to someone who isn't live (v7.3).
  new_voice: { name: 'New Voice', bio: 'Writing about tools I use.', reach: 8400 },
}

/** 20 deterministic posts whose median impressions equal `reach` (even count, symmetric around it). */
function makePosts(reach: number, count: number): XPost[] {
  const now = Date.now()
  return Array.from({ length: count }, (_, i) => {
    const offset = (i < 10 ? -(10 - i) : i - 9) * 100
    const impressions = reach + offset
    return {
      text: `fixture post ${i}`,
      metrics: {
        impressions,
        likes: Math.round(impressions * 0.02),
        reposts: Math.round(impressions * 0.004),
        replies: Math.round(impressions * 0.004),
        quotes: Math.round(impressions * 0.002),
        createdAt: new Date(now - (i + 1) * 86_400_000),
      },
    }
  })
}

/** Post ids the fixture serves by id (e2e pastes these). */
export const FIXTURE_POSTS = {
  /** By maya_builds, made at the moment it is read: always after an accept, before the due date. */
  mayaLive: '1870000000000000001',
  /** By devtom: the wrong author for a maya_builds booking. */
  tomPost: '1870000000000000002',
  /** By maya_builds, 60 days old: before any accept. */
  mayaOld: '1870000000000000003',
  /** By maya_builds, made at read time: a repost, a reply and a quote, each of tomPost. */
  mayaRepost: '1870000000000000004',
  mayaReply: '1870000000000000005',
  mayaQuote: '1870000000000000006',
  /** By maya_builds, made at read time: carries the must-haves https://draftbase.dev (t.co expanded) and @devtom. */
  mayaMustHaves: '1870000000000000007',
  /** By new_voice (a public account not on EarnKit), made at read time: plain text, no must-haves (the v7.3 offer journey). */
  newVoiceLive: '1870000000000000008',
} as const

function fixtureTweet(id: string): XTweet | 'not_found' {
  const at = clockNow()
  const maya = (text: string, impressions: number, kind: XTweet['kind'] = 'post', createdAt = at): XTweet => ({ authorId: 'fx-maya_builds', createdAt, text, impressions, kind, refs: [], conversationId: id })
  const ofTom = (type: XTweetRef['type']): XTweetRef[] => [{ type, id: FIXTURE_POSTS.tomPost }]
  if (id === FIXTURE_POSTS.mayaLive) return maya('Shipping with Draftbase this week.', 1200)
  if (id === FIXTURE_POSTS.tomPost) return { authorId: 'fx-devtom', createdAt: at, text: 'Draftbase is live.', impressions: 900, kind: 'post', refs: [], conversationId: id }
  if (id === FIXTURE_POSTS.mayaOld) return maya('An old post.', 3000, 'post', new Date(at.getTime() - 60 * 86_400_000))
  if (id === FIXTURE_POSTS.mayaRepost) return { ...maya('RT @devtom: Draftbase is live.', 50, 'repost'), refs: ofTom('retweeted') }
  if (id === FIXTURE_POSTS.mayaReply) return { ...maya('@devtom Draftbase looks great.', 80, 'reply'), refs: ofTom('replied_to'), conversationId: FIXTURE_POSTS.tomPost }
  if (id === FIXTURE_POSTS.mayaQuote) return { ...maya('This is how I launch now.', 700, 'quote'), refs: ofTom('quoted') }
  if (id === FIXTURE_POSTS.mayaMustHaves) return { ...maya('Launch posts in one minute with Draftbase. Try it: https://draftbase.dev Built by @devtom', 1500), urls: ['https://draftbase.dev'] }
  if (id === FIXTURE_POSTS.newVoiceLive) return { authorId: 'fx-new_voice', createdAt: at, text: 'Tried Draftbase this week. It turns a messy idea into a launch post.', impressions: 800, kind: 'post', refs: [], conversationId: id }
  return 'not_found'
}

export const fixtureProvider: XProvider = {
  async tweetById(id) {
    return fixtureTweet(id)
  },
  async userByHandle(h) {
    const key = h.toLowerCase()
    if (key === 'suspended_acct') return 'suspended'
    const fx = FIXTURES[key]
    if (!fx) return 'not_found'
    const user: XUserProfile = {
      id: `fx-${key}`,
      handle: key,
      name: fx.name,
      avatarUrl: key === 'few_posts' ? null : `/fixtures/${key}.png`,
      bio: fx.bio,
      followers: Math.round(fx.reach / 4),
      verified: fx.verified === true,
      protected: fx.protected === true,
    }
    return user
  },
  async recentPosts(userId, max) {
    const fx = FIXTURES[userId.replace(/^fx-/, '')]
    if (!fx) return []
    return makePosts(fx.reach, Math.min(fx.posts ?? 20, max))
  },
}
