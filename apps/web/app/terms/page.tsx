import { connection } from 'next/server';
import { LegalPage } from '../ui/LegalPage';
import { introsOn } from '../../lib/intros/base';
import { INTROS_UPDATED, TERMS } from '../../lib/legal-intros';
import { pageMeta } from '../../lib/meta';
import { ESCROW_ADDRESS, ESCROW_BASESCAN } from '../../lib/site';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('Terms', 'The short version of how EarnKit works and what each side agrees to.');

export default async function TermsPage() {
  await connection();
  if (introsOn()) return <LegalPage title="Terms" lede="Plain words. By using EarnKit you agree to these." updated={INTROS_UPDATED} sections={TERMS} />;
  return (
    <LegalPage
      title="Terms"
      lede="Plain words. By using EarnKit you agree to these."
      sections={[
        {
          title: 'What EarnKit is',
          p: [
            'EarnKit lets founders book 15 minute video calls with people who take them, and creators on X for posts, videos, quote posts and podcast mentions. People and creators set their own prices. EarnKit is a marketplace. It is not a party to the deal between a founder and the person they book.',
          ],
        },
        {
          title: 'Money',
          p: [
            `EarnKit never holds funds. Payments are made in USDC on Base and run through an audited escrow contract ([${ESCROW_ADDRESS}](${ESCROW_BASESCAN})). For a call, the money goes to the person 24 hours after the call ends, or as soon as the founder says it went fine, or back to the founder, by the rules in the [Docs](/docs#after-the-call). For a post, it goes to the creator 24 hours after the post goes live, or back to the founder by [these rules](/docs#changes-and-refunds).`,
            "The person or creator pays no fees and gets the whole price. The founder pays 25% on top for a call and 10% on top for a post, taken only when the money is released. Network costs on Base are paid by EarnKit.",
            'Payments on a blockchain cannot be reversed by EarnKit outside the escrow rules. Check your wallet address before you save it.',
          ],
        },
        {
          title: 'Calls',
          p: [
            "A call is 15 minutes, one to one, on the video link the calendar booking gives you. EarnKit does not host or record calls, and is not part of what you say to each other. What someone tells you on a call is their own view, not EarnKit's.",
            'If you take calls, a yes is a promise to be there at the time you two pick, or to call it off before it starts. The booking link you give us is shown only to founders who have paid you.',
            "If you book a call, that link is for booking your call. Please don't pass it on.",
            'How to pick, move or call off a time, and what happens when someone does not show up, is in the [Docs](/docs#call-time), which are part of these terms.',
            'When the two sides disagree, EarnKit reads what both wrote and decides within 7 days. If there is no decision by then, the founder gets the full amount back.',
          ],
        },
        {
          title: 'Creators',
          p: [
            'You post by hand, from your own account, with X\'s Paid partnership label turned on. You follow X\'s rules and the law where you live, including any rules on paid posts and taxes.',
            'Prices you set are yours to change. A booking you accept is a promise to post by its due date.',
          ],
        },
        {
          title: 'Founders',
          p: [
            'What you write when you ask for a call or a post must be honest and legal. No scams, no misleading claims, nothing X does not allow. X does not allow paid partnerships for crypto products in the EU, the UK or Australia.',
            'If a post doesn\'t match the booking, you can flag it until it is paid out. EarnKit reviews every flag within 2 days and either releases or refunds.',
          ],
        },
        {
          title: 'Fair use',
          p: [
            'Don\'t use EarnKit to buy likes, reposts or follows, to spam, or to get around these terms. We can remove anyone who does. Money already in escrow still follows the escrow rules.',
          ],
        },
        {
          title: 'No guarantees',
          p: [
            'View and engagement numbers come from public posts on X and are not a promise of results. EarnKit is provided as is, and to the extent the law allows, EarnKit is not liable for indirect losses or for what the people on it do.',
          ],
        },
        {
          title: 'Questions',
          p: ['DM [@EarnKitAI](https://x.com/EarnKitAI) on X. If these terms change, this page changes and the date above moves.'],
        },
      ]}
    />
  );
}
