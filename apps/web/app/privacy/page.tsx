import { connection } from 'next/server';
import { LegalPage } from '../ui/LegalPage';
import { introsOn } from '../../lib/intros/base';
import { INTROS_UPDATED, PRIVACY } from '../../lib/legal-intros';
import { pageMeta } from '../../lib/meta';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('Privacy', 'What EarnKit reads, what it keeps and what it never does.');

export default async function PrivacyPage() {
  await connection();
  if (introsOn()) return <LegalPage title="Privacy" lede="What we read, what we keep, and what we never do." updated={INTROS_UPDATED} sections={PRIVACY} />;
  return (
    <LegalPage
      title="Privacy"
      lede="What we read, what we keep, and what we never do."
      sections={[
        {
          title: 'What we read from X',
          p: [
            'Your public profile (name, handle, photo, bio, follower count). If you sell posts, also the public numbers on your recent posts, such as views, likes and reposts. That is how we work out how many people see a typical post of yours. When you deliver a post, we read the post you link. We read nothing on X for a call.',
            'We never post for you, never follow, like or repost for you, and never read your DMs.',
          ],
        },
        {
          title: 'What we keep',
          p: [
            'Your X profile and post numbers and your prices. When you book or get booked: the booking, its brief and the wallet address you give for payouts. If you add an email, we keep that too.',
            "If you take calls: who you are, what you can be booked for, what you don't take calls for, your price and your booking link. For each call: what the founder wrote, the times you two entered, and anything either of you tells us about how it went.",
            "If you search on Find people and nobody fits, we keep the words you typed, so we know who to invite. If you leave an email there, a person at EarnKit may write to you when someone fits. A signed-in account is kept with the search.",
            'We never have the call itself. EarnKit does not host or record calls.',
            'Signing in puts a cookie in your browser to keep you signed in. A request you have not sent yet is kept in your browser, not by us.',
            'We use no ad trackers and no third-party analytics. If we add our own analytics, they will be listed here.',
          ],
        },
        {
          title: 'Money',
          p: [
            'Payments go through an audited escrow contract on Base. EarnKit never holds the money. Payments on Base are public, so anyone can see a booking\'s transactions on Basescan.',
          ],
        },
        {
          title: 'Who sees what',
          p: [
            'Your page shows your name, handle, photo, bio and prices once you go live, with your typical reach if you sell posts. If you take calls, it also shows your topics and, from 1,000 up, your followers. While your calls are on, all of this can be shown on Find people and on the home page. Turning calls off on your page takes you off both, within a few minutes.',
            "Your booking link is never public. A founder sees it on their booking page after paying you, and no longer once the call is paid out, called off or being looked at.",
            "What a founder writes to you is seen only by you two, and by EarnKit when we look into a problem. If you tell us a call went wrong, or answer when they do, the other side sees what you wrote. A note you add while EarnKit decides is seen only by us. We don't sell your data.",
          ],
        },
        {
          title: 'Messages',
          p: ['Updates on your bookings come by email if you add one, and in the bell on EarnKit. Every booking email has a link at the bottom to turn them off, and you can do it on your page too. The bell keeps working either way.',
            'If you leave an email with a search on Find people, we use it to write to you when someone fits. To have it removed, DM [@EarnKitAI](https://x.com/EarnKitAI) on X.',],
        },
        {
          title: 'Deleting your data',
          p: [
            'DM [@EarnKitAI](https://x.com/EarnKitAI) on X and we will delete your account and data. Records of finished payments stay on Base, which no one can delete.',
          ],
        },
      ]}
    />
  );
}
