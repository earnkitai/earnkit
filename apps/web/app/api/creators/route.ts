import { searchCreators, MAX_Q } from '../../../lib/search'
import { TOPICS } from '../../../lib/worth/topics'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  const q = sp.get('q') ?? ''
  const topic = sp.get('topic') ?? ''
  const max = sp.get('max_price')
  if (q.length > MAX_Q) return Response.json({ error: 'q too long' }, { status: 400, headers })
  if (topic && !(TOPICS as readonly string[]).includes(topic))
    return Response.json({ error: 'unknown topic' }, { status: 400, headers })
  let maxPrice: number | undefined
  if (max) {
    maxPrice = Number(max)
    if (!Number.isFinite(maxPrice) || maxPrice < 0)
      return Response.json({ error: 'bad max_price' }, { status: 400, headers })
  }
  try {
    const list = await searchCreators({ q, topic: topic || undefined, maxPrice })
    return Response.json(list, { headers })
  } catch (e) {
    console.error(`creators search: ${e instanceof Error ? e.message : 'failed'}`)
    return Response.json({ error: 'search failed' }, { status: 500, headers })
  }
}
