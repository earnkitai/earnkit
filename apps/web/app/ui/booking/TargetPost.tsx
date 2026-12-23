import type { Booking } from '../../../lib/booking/machine';
import { TARGET } from '../../../lib/formats';
import { FORMAT } from './format';

/** A quote post: the founder's post it is for, to open. Only the two of them (and the owner) see it, never the public. */
export function TargetPost({ b }: { b: Booking }) {
  const t = TARGET[b.format];
  const { Icon } = FORMAT[b.format];
  if (!t || !b.targetUrl) return null;
  return (
    <ul className="cbmust">
      <li>
        <Icon size={16} aria-hidden="true" />
        <span>
          {t.label}
          <a className="cbtarget" href={b.targetUrl} target="_blank" rel="noopener noreferrer">
            {b.targetUrl.replace(/^https:\/\//, '')}
          </a>
        </span>
      </li>
    </ul>
  );
}
