import { introsOn } from '../../lib/intros/base';
import { introsLlmsTxt, llmsTxt } from '../../lib/llms';
import { siteUrl } from '../../lib/site';

export const dynamic = 'force-dynamic';

export function GET() {
  return new Response((introsOn() ? introsLlmsTxt : llmsTxt)(siteUrl()), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}
