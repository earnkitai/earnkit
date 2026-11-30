/**
 * v3.8 G-A: a fake site for the official-page reader's tests: per URL, the answer to each user agent, served through
 * safeReadPage's own guards by an injected resolver and transport (never the network).
 */
import type { PageReader } from '../official-page';
import { safeReadPage, VERIFIER_BROWSER_UA, type Resolver, type Transport } from '../safe-fetch';

type Answer = { status: number; body: string; contentType?: string; location?: string };
/** A site: per URL, the answer to each user agent (`browser` for VERIFIER_BROWSER_UA, else `plain`). */
export type Site = Record<string, { plain: Answer; browser?: Answer }>;

/** A resolver and transport serving `site` in `chunk`-byte pieces, recording each request's URL and user agent. */
export function serve(site: Site, chunk = 4_096) {
  const requests: { url: string; ua: string | undefined }[] = [];
  const resolve: Resolver = async () => [{ address: '93.184.216.34', family: 4 }];
  const transport: Transport = async ({ url, userAgent }) => {
    requests.push({ url: url.href, ua: userAgent });
    const entry = site[url.href];
    const a: Answer = entry ? (userAgent === VERIFIER_BROWSER_UA && entry.browser ? entry.browser : entry.plain) : { status: 404, body: 'Not Found' };
    const bytes = Buffer.from(a.body);
    return {
      status: a.status,
      contentType: a.contentType ?? 'text/html; charset=utf-8',
      ...(a.location && { location: a.location }),
      body: (async function* () {
        for (let i = 0; i < bytes.byteLength; i += chunk) yield new Uint8Array(bytes.subarray(i, i + chunk));
      })(),
    };
  };
  const read: PageReader = (url, opts) => safeReadPage(url, { resolve, transport, ...(opts?.json && { accept: 'application/json' }) });
  return { resolve, transport, requests, read };
}

