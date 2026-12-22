/** share-on-x.html: black with a soft blue/violet glow (the creator cards: /u/[handle] and the /b receipt). */
export const GLOW = [
  'radial-gradient(ellipse 840px 567px at 100% 0%, rgba(92,118,255,0.55) 0%, rgba(92,118,255,0) 60%)',
  'radial-gradient(ellipse 720px 504px at 0% 100%, rgba(165,120,255,0.35) 0%, rgba(165,120,255,0) 60%)',
].join(', ');

/** The avatar as a data URI, or null. Only X's image host; a slow or broken avatar never breaks the card. */
export async function avatarData(url: string | null): Promise<string | null> {
  if (!url || !url.startsWith('https://pbs.twimg.com/')) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^image\/(png|jpe?g)/.test(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 1_000_000) return null;
    return `data:${type.split(';')[0]};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}
