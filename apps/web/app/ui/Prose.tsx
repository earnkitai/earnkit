import Link from 'next/link';
import { linkParts } from '../../lib/docs-copy';

/** A paragraph of plain text with [text](url) links. Site links use next/link; others open in a new tab. */
export function Para({ text }: { text: string }) {
  return (
    <p>
      {linkParts(text).map((part, i) =>
        'href' in part ? (
          part.href.startsWith('/') && !part.href.endsWith('.txt') ? (
            <Link key={i} href={part.href}>{part.text}</Link>
          ) : (
            <a key={i} href={part.href} {...(part.href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
              {part.text}
            </a>
          )
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </p>
  );
}
