import Link from 'next/link';
import type { ReactNode } from 'react';
import { ChatCenteredText, Microphone, VideoCamera } from '@phosphor-icons/react/dist/ssr';
import { FORMATS, type FormatKey } from '../../lib/creator-page';

export const FORMAT_ICONS: Record<FormatKey, ReactNode> = {
  post: <ChatCenteredText size={20} />,
  video: <VideoCamera size={20} />,
  podcast: <Microphone size={20} />,
};

const SHORT: Record<FormatKey, string> = { post: 'Post', video: 'Video', podcast: 'Podcast' };

/** One bookable format on a creator page: icon, label, what it is, price, Book. */
export function OfferRow({ format, price, href }: { format: FormatKey; price: number; href: string }) {
  const f = FORMATS.find((x) => x.key === format)!;
  return (
    <div className="of">
      <div className="ofl">
        <div className="ic" aria-hidden="true">
          {FORMAT_ICONS[format]}
        </div>
        <div>
          <div className="oft">
            <span className="long">{f.label}</span>
            <span className="short" aria-hidden="true">{SHORT[format]}</span>
          </div>
          <div className="mut ofd">{f.description}</div>
        </div>
      </div>
      <div className="ofr">
        <div className="ext ofp">${price.toLocaleString('en-US')}</div>
        <Link href={href} scroll={false} className="btn sm ofb">
          Book
        </Link>
      </div>
    </div>
  );
}
