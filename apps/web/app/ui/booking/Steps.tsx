import type { ReactNode } from 'react';
import type { BookingState } from '../../../lib/booking/machine';
import { statusOf } from '../../../lib/booking/status';

export type Step = { key: string; state: 'done' | 'now' | 'next'; icon: ReactNode; t: ReactNode; d?: ReactNode };

/** Icon steps in a row (mocks 6c, 7c). A line between two done steps is solid, else faint. */
export function Steps({ items }: { items: Step[] }) {
  return (
    <ol className="steps">
      {items.flatMap((s, i) => [
        ...(i > 0
          ? [<li key={`ln-${s.key}`} className={items[i - 1].state === 'done' && s.state === 'done' ? 'ln' : 'ln off'} aria-hidden="true" />]
          : []),
        <li key={s.key} className={`st ${s.state}`}>
          <div className="c" aria-hidden="true">
            {s.icon}
          </div>
          <div className="t">{s.t}</div>
          {s.d && <div className="d">{s.d}</div>}
        </li>,
      ])}
    </ol>
  );
}

const TRACK = (['requested', 'accepted', 'funded', 'live', 'released'] as const).map((s) => statusOf(s).label);

/**
 * The five-step track every booking sits on: Requested, Accepted, Locked, Live, Paid. Where it is comes from
 * statusOf, so the words match the status shown everywhere else. A closed booking has no track.
 */
export function Track({ state, icons, dates = {} }: { state: BookingState; icons: ReactNode[]; dates?: Partial<Record<number, string>> }) {
  const at = statusOf(state).step;
  const done = state === 'released';
  const items: Step[] = TRACK.map((t, i) => ({
    key: t,
    state: done || i < at ? 'done' : i === at ? 'now' : 'next',
    icon: icons[i],
    t,
    d: dates[i],
  }));
  return <Steps items={items} />;
}
