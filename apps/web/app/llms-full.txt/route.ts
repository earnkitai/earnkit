import { docsMarkdown } from '../../lib/docs-copy';
import { siteUrl } from '../../lib/site';

export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(docsMarkdown(siteUrl()), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}
