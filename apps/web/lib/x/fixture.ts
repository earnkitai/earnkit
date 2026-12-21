import type { XProvider, XUserProfile, XPost } from './provider'

type Fx = { name: string; bio: string; reach: number; posts?: number; protected?: boolean }

// Photos are local files (public/fixtures, scripts/fixture-avatars.mts), never an external host.
// few_posts has none so the initial fallback stays covered.
const FIXTURES: Record<string, Fx> = {
  maya_builds: { name: 'Maya Chen', bio: 'Building AI agents and LLM tools. Shipping every week.', reach: 38200 },
  devtom: { name: 'Tom Reyes', bio: 'Developer tools, SDK and API design. Open source.', reach: 42000 },
  ana_ships: { name: 'Ana Lima', bio: 'Product design, UI and UX. Figma every day.', reach: 19500 },
  samokoro: { name: 'Sam Okoro', bio: 'Startups, founder, crypto and onchain builder.', reach: 61700 },
  leapark: { name: 'Lea Park', bio: 'Writing about products and people.', reach: 27300 },
  ravi_ai: { name: 'Ravi Shah', bio: 'Machine learning and AI research notes.', reach: 12800 },
  few_posts: { name: 'Few Posts', bio: 'New here.', reach: 5000, posts: 3 },
  locked_acct: { name: 'Locked Account', bio: 'Private.', reach: 5000, protected: true },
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

export const fixtureProvider: XProvider = {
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
