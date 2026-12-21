import type { ReactNode } from 'react';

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
