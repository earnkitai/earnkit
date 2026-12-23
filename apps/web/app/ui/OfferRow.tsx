import Link from 'next/link';
import type { SaleFormat } from '../../lib/formats';
import { FORMATS } from '../../lib/creator-page';
import { FORMAT } from './booking/format';

/** One bookable format on a creator page: icon, label, what it is, price, Book. */
export function OfferRow({ format, price, href }: { format: SaleFormat; price: number; href: string }) {
  const f = FORMATS.find((x) => x.key === format)!;
  const { Icon, label: short } = FORMAT[format];
  return (
    <div className="of">
      <div className="ofl">
        <div className="ic" aria-hidden="true">
          <Icon size={20} />
        </div>
        <div>
          <div className="oft">
            <span className="long">{f.label}</span>
            <span className="short" aria-hidden="true">{short}</span>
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
