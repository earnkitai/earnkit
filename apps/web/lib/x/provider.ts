import type { PostMetrics } from '../worth/worth'
import { fixtureProvider } from './fixture'
import { realProvider } from './real'

export type XUserProfile = {
  id: string
  handle: string
  name: string
  avatarUrl: string | null
  bio: string
  followers: number
  /** X's own verified flag at the time of the read. */
  verified: boolean
  protected: boolean
}

export type XPost = { text: string; metrics: PostMetrics }

/** What a post is: its own post, a quote of another, a reply, or a repost (retweet). */
export type XTweetKind = 'post' | 'quote' | 'reply' | 'repost'
/** Another post this one points at: the one it answers, quotes or reposts. */
export type XTweetRef = { type: 'replied_to' | 'quoted' | 'retweeted'; id: string }
/** One post read by id (the post check). Links in `text` are expanded (no t.co). Impressions null when X hides them. */
export type XTweet = {
  authorId: string
  createdAt: Date
  text: string
  impressions: number | null
  /** One word for the post. A reply that also quotes is 'reply': read `refs` when it matters which post it points at. */
  kind: XTweetKind
  refs: XTweetRef[]
  /** The id of the post that started the conversation (its own id when it started one). */
  conversationId: string | null
  /** X's expanded URLs for the links in the post (entities.urls[].expanded_url), when the read gave them. */
  urls?: string[]
}

export interface XProvider {
  userByHandle(h: string): Promise<XUserProfile | 'not_found' | 'suspended'>
  recentPosts(userId: string, max: number): Promise<XPost[]>
  /** One post by id: deleted, protected or unknown is 'not_found'. Costs one post read (X_COSTS.postRead). */
  tweetById(id: string): Promise<XTweet | 'not_found'>
  /** False when the provider can't call X at all (no credentials). Checked before anything is charged. */
  ready?(): boolean
}

export function getProvider(): XProvider {
  // The fixture is a test fake: never in production, whatever the env says (I4).
  return process.env.KIT_FIXTURE_X === '1' && process.env.NODE_ENV !== 'production' ? fixtureProvider : realProvider
}
