/** A creator's X avatar, or their initial on the soft gradient. */
export function CreatorAvatar({ name, handle, url, size }: { name: string; handle: string; url: string | null; size: number }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" width={size} height={size} className="av" style={{ width: size, height: size }} />;
  }
  return (
    <span className="av a1" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}>
      {(name || handle).charAt(0).toUpperCase()}
    </span>
  );
}
