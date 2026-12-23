/** What /creators does with the text in its one box: is it an X handle, and is that handle already listed? */

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

export function handleFromQuery(q: string): string | null {
  const t = q.trim();
  let h: string;
  const url = /(?:x|twitter)\.com\//i.exec(t);
  if (t.startsWith('@')) h = t.slice(1);
  else if (url) h = t.slice(url.index + url[0].length).split(/[/?#\s]/)[0] ?? '';
  else h = t;
  return HANDLE.test(h) ? h : null;
}

export function offerHandle(
  q: string,
  list: { handle: string }[],
): { handle: string; exact: boolean } | null {
  const h = handleFromQuery(q);
  if (!h) return null;
  const hit = list.find((c) => c.handle.toLowerCase() === h.toLowerCase());
  return hit ? { handle: hit.handle, exact: true } : { handle: h, exact: false };
}
