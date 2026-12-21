import { audience, type AudienceInput } from '../../lib/worth/audience';

/** "✓ Real audience · posts about AI" or "Audience looks inflated", with the three checks in a details. No client JS. */
export function AudienceLine({ input, topics }: { input: AudienceInput; topics: string[] }) {
  const a = audience(input);
  if (a.verdict === 'unknown') return null;
  const about = topics.slice(0, 2).join(' and ');
  const line = a.verdict === 'real' ? `✓ Real audience${about ? ` · posts about ${about}` : ''}` : 'Audience looks inflated';
  return (
    <details className={`cpaud ${a.verdict}`}>
      <summary>{line}</summary>
      <ul>
        {a.checks.map((c) => (
          <li key={c.key}>
            {c.ok ? '✓' : '✗'} {c.label}
          </li>
        ))}
      </ul>
    </details>
  );
}
