import { Avatar } from './Avatar';

/** A creator's X photo at `size`, or their initial on the soft gradient. */
export function CreatorAvatar({ name, handle, url, size }: { name: string; handle: string; url: string | null; size: number }) {
  return (
    <Avatar url={url} label={name || handle} size={size} style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} />
  );
}
