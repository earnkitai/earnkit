import { LegalPage } from '../ui/LegalPage';
import { pageMeta } from '../../lib/meta';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('Privacy', 'What EarnKit reads, what it keeps and what it never does.');

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy"
      lede="What we read, what we keep, and what we never do."
      sections={[
        {
          title: 'What we read from X',
          p: [
            'Your public profile (name, handle, photo, bio) and the public numbers on your recent posts, such as views, likes and reposts. That is how we work out how many people see a typical post of yours. When you deliver a booking, we read the post you link.',
            'We never post for you, never follow, like or repost for you, and never read your DMs.',
          ],
        },
        {
          title: 'What we keep',
          p: [
            'Your X profile and post numbers and your prices. When you book or get booked: the booking, its brief and the wallet address you give for payouts. If you add an email, we keep that too.',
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
            'Your page shows your name, handle, photo, bio, typical reach and prices once you go live. Briefs are seen only by the founder and creator in that booking, and by EarnKit when reviewing a flag. We don\'t sell your data.',
          ],
        },
        {
          title: 'Messages',
          p: ['Updates on your bookings come by email if you add one, and in the bell on EarnKit. Nothing else.'],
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
