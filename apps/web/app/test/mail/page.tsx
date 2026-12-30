import { fakeMail } from '../../../lib/intros/fake-mail';
import { siteUrl } from '../../../lib/site';
import { testOn } from '../on';

export const dynamic = 'force-dynamic';

/** Its buttons go through /test/open, so that an email opens as its reader, whoever this browser was before. */
export default function MailPage() {
  if (!testOn()) return null;
  const sent = [...fakeMail.state.sent].reverse();
  return (
    <>
      <h1>Emails</h1>
      <p>What EarnKit would have sent, newest first. Nothing left this computer. Its buttons make you the reader of that email.</p>
      {!sent.length && <p>None yet. They are gone after a restart of the server.</p>}
      {sent.map((m, i) => (
        <details key={m.idempotencyKey} open={i === 0}>
          <summary><b>{m.subject}</b><br />To {m.to}</summary>
          <iframe title={m.subject} srcDoc={m.html.replace('<head>', '<head><base target="_top">').replaceAll(`${siteUrl()}/intro/open?`, '/test/open?')} />
        </details>
      ))}
    </>
  );
}
