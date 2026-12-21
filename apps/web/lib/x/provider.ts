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
  protected: boolean
}

export type XPost = { text: string; metrics: PostMetrics }

export interface XProvider {
  userByHandle(h: string): Promise<XUserProfile | 'not_found' | 'suspended'>
  recentPosts(userId: string, max: number): Promise<XPost[]>
  /** False when the provider can't call X at all (no credentials). Checked before anything is charged. */
  ready?(): boolean
}

export function getProvider(): XProvider {
  return process.env.KIT_FIXTURE_X === '1' ? fixtureProvider : realProvider
}
