import { LegalPage } from '../ui/LegalPage';
import { pageMeta } from '../../lib/meta';
import { ESCROW_ADDRESS, ESCROW_BASESCAN } from '../../lib/site';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('Terms', 'The short version of how EarnKit works and what each side agrees to.');

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms"
      lede="Plain words. By using EarnKit you agree to these."
      sections={[
        {
          title: 'What EarnKit is',
          p: [
            'EarnKit lets founders book creators on X for posts, videos, quote posts and podcast mentions, at prices the creators set. EarnKit is a marketplace. It is not a party to the deal between a founder and a creator.',
          ],
        },
        {
          title: 'Money',
          p: [
            `EarnKit never holds funds. Payments are made in USDC on Base and run through an audited escrow contract ([${ESCROW_ADDRESS}](${ESCROW_BASESCAN})). The money goes to the creator 24 hours after the post goes live, or back to the founder by the rules in the [Docs](/docs#changes-and-refunds).`,
            'Creators pay no fees. Founders pay 10% on top of the creator\'s price, taken only when the money is released. Network costs on Base are paid by EarnKit.',
            'Payments on a blockchain cannot be reversed by EarnKit outside the escrow rules. Check your wallet address before you save it.',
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
            'Briefs must be honest and legal. No scams, no misleading claims, nothing X does not allow. X does not allow paid partnerships for crypto products in the EU, the UK or Australia.',
            'If a post doesn\'t match the booking, flag it within 48 hours. EarnKit reviews every flag within 2 days and either releases or refunds.',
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
            'View and engagement numbers come from public posts on X and are not a promise of results. EarnKit is provided as is, and to the extent the law allows, EarnKit is not liable for indirect losses or for what creators and founders do.',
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
