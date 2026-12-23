import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTweet, realProvider } from './real'
import { fixtureProvider, FIXTURE_POSTS } from './fixture'

test('parseTweet: author, time, impressions, and t.co links expanded in the text', () => {
  const r = parseTweet({
    data: {
      id: '1',
      conversation_id: '1',
      author_id: '42',
      created_at: '2026-12-20T10:00:00.000Z',
      text: 'Try it https://t.co/abc and https://t.co/xyz',
      public_metrics: { impression_count: 1234 },
      entities: {
        urls: [
          { url: 'https://t.co/abc', expanded_url: 'https://earnkit.com/go/abcdefgh23' },
          { url: 'https://t.co/xyz', expanded_url: 'https://draftbase.app' },
        ],
      },
    },
  })
  assert.deepEqual(r, {
    authorId: '42',
    createdAt: new Date('2026-12-20T10:00:00.000Z'),
    text: 'Try it https://earnkit.com/go/abcdefgh23 and https://draftbase.app',
    impressions: 1234,
    kind: 'post',
    refs: [],
    conversationId: '1',
    urls: ['https://earnkit.com/go/abcdefgh23', 'https://draftbase.app'],
  })
})

test('parseTweet: kind from referenced_tweets (repost wins, then reply, then quote)', () => {
  const k = (types: string[]) => {
    const r = parseTweet({ data: { author_id: '1', created_at: '2026-12-20T10:00:00Z', text: '', referenced_tweets: types.map((type) => ({ type, id: '9' })) } })
    return r === 'not_found' ? r : r.kind
  }
  assert.equal(k([]), 'post')
  assert.equal(k(['quoted']), 'quote')
  assert.equal(k(['replied_to']), 'reply')
  assert.equal(k(['replied_to', 'quoted']), 'reply')
  assert.equal(k(['retweeted']), 'repost')
})

test('parseTweet: keeps every referenced post with its id, and the conversation', () => {
  const r = parseTweet({
    data: {
      author_id: '1',
      created_at: '2026-12-20T10:00:00Z',
      text: '',
      conversation_id: '1860000000000000001',
      referenced_tweets: [{ type: 'replied_to', id: '1860000000000000002' }, { type: 'quoted', id: '1860000000000000003' }, { type: 'new_kind', id: '4' }, { type: 'quoted' }],
    },
  })
  assert.ok(r !== 'not_found')
  assert.deepEqual(r.refs, [{ type: 'replied_to', id: '1860000000000000002' }, { type: 'quoted', id: '1860000000000000003' }])
  assert.equal(r.conversationId, '1860000000000000001')
  const bare = parseTweet({ data: { author_id: '1', created_at: '2026-12-20T10:00:00Z', text: '' } })
  assert.ok(bare !== 'not_found')
  assert.deepEqual({ refs: bare.refs, conversationId: bare.conversationId }, { refs: [], conversationId: null })
})

test('tweetById asks X for the references and the conversation in its one read', async (t) => {
  const saved = process.env.X_BEARER_TOKEN
  process.env.X_BEARER_TOKEN = 'test'
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (u: string) => {
    urls.push(u)
    return new Response('{}')
  })
  try {
    await realProvider.tweetById('123')
  } finally {
    if (saved === undefined) delete process.env.X_BEARER_TOKEN
    else process.env.X_BEARER_TOKEN = saved
  }
  assert.equal(urls.length, 1)
  const fields = (new URL(urls[0]).searchParams.get('tweet.fields') ?? '').split(',')
  assert.ok(fields.includes('referenced_tweets') && fields.includes('conversation_id'))
})

test('parseTweet: a long post reads its note_tweet text and links', () => {
  const r = parseTweet({
    data: {
      author_id: '42',
      created_at: '2026-12-20T10:00:00.000Z',
      text: 'short https://t.co/a',
      public_metrics: {},
      note_tweet: { text: 'long text https://t.co/b', entities: { urls: [{ url: 'https://t.co/b', expanded_url: 'https://earnkit.com/go/x' }] } },
    },
  })
  assert.ok(r !== 'not_found')
  assert.equal(r.text, 'long text https://earnkit.com/go/x')
  assert.deepEqual(r.urls, ['https://earnkit.com/go/x'])
  assert.equal(r.impressions, null)
})

test('parseTweet: deleted, protected or malformed is not_found', () => {
  assert.equal(parseTweet({ errors: [{ title: 'Not Found Error' }] }), 'not_found')
  assert.equal(parseTweet({}), 'not_found')
  assert.equal(parseTweet({ data: { author_id: '1', created_at: 'nope' } }), 'not_found')
})

test('fixture tweetById: known ids, unknown is not_found', async () => {
  const live = await fixtureProvider.tweetById(FIXTURE_POSTS.mayaLive)
  assert.ok(live !== 'not_found')
  assert.equal(live.authorId, 'fx-maya_builds')
  assert.ok(Math.abs(live.createdAt.getTime() - Date.now()) < 5000)
  const other = await fixtureProvider.tweetById(FIXTURE_POSTS.tomPost)
  assert.ok(other !== 'not_found' && other.authorId === 'fx-devtom')
  assert.equal(await fixtureProvider.tweetById('1'), 'not_found')
  const kinds = await Promise.all([FIXTURE_POSTS.mayaRepost, FIXTURE_POSTS.mayaReply, FIXTURE_POSTS.mayaQuote].map((id) => fixtureProvider.tweetById(id)))
  assert.deepEqual(kinds.map((t) => (t === 'not_found' ? t : t.kind)), ['repost', 'reply', 'quote'])
})
