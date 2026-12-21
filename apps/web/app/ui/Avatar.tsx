'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * An X profile photo that falls back to the initial circle when the URL is dead (X photo URLs stop
 * working when someone changes their photo), so a broken-image icon never shows.
 */
export function Avatar({
  url,
  label,
  size,
  className = 'av',
  fallbackClassName = 'av a1',
  style,
}: {
  url: string | null | undefined;
  /** Name or handle; its first letter is the fallback. */
  label: string;
  size: number;
  className?: string;
  fallbackClassName?: string;
  style?: CSSProperties;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  // An error before hydration never reaches onError; check once mounted.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0 && url) setFailed(url);
  }, [url]);

  if (url && failed !== url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img ref={img} src={url} alt="" width={size} height={size} className={className} style={style} onError={() => setFailed(url)} />
    );
  }
  return (
    <span className={fallbackClassName} aria-hidden="true" style={style}>
      {label.replace(/^@/, '').charAt(0).toUpperCase()}
    </span>
  );
}
