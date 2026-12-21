import { WORTH } from './worth/config';
import { ESCROW_ADDRESS, ESCROW_BASESCAN, X_URL } from './site';

/** /llms.txt in the llmstxt.org format: H1, a quoted summary, then sections of links. */
export function llmsTxt(site: string): string {
  return `# EarnKit

> Know your worth. EarnKit shows creators on X what a sponsored post from them is worth, based on how many people see their posts, and lets founders book them for it. Payment is USDC on Base, locked in an audited escrow contract until the post is live. Creators pay no fees; founders pay 10% on top, and a founder's first booking has no fee.

## How worth is worked out

- Typical reach: the median views of a creator's last ${WORTH.postsConsidered} original posts from the past ${WORTH.windowDays} days (no replies or reposts). Fewer than ${WORTH.minPosts} posts means not enough data yet.
- Price of a post: typical reach / 1,000 x $${WORTH.cpm.toFixed(2)}, rounded to $5 under $100, $10 under $1,000 and $50 above that. Minimum $${WORTH.minPostPrice}.
- Example: 38,200 people see a typical post, so a post is $180, a video $540 and a podcast mention $300.
- Creators can set their own prices after that. Creators not on EarnKit show a rough range only, never a bookable price.

## Formats and fees

- Post: a post or quote post on X. Due within 7 days of payment.
- Video: the creator records and posts a video. ${WORTH.videoMultiplier} x the post price. Due within 10 days.
- Podcast or Space: a mention on their show. ${WORTH.podcastMultiplier} x the post price. Due within 21 days.
- Creators pay 0%. Founders pay 10% on top, taken only when the money is released, so every refund is 100%. Your first booking has no fee.
- Posts carry X's Paid partnership label. X does not allow crypto paid partnerships in the EU, the UK or Australia.

## Booking and escrow on Base

- Booking is live. A founder picks a creator and a format, writes a brief and pays on Base. The creator replies within 48 hours, posts on X and pastes the link. EarnKit reads the post, never writes it. After 48 hours with no flag, the creator is paid the full price.

- The founder pays USDC on Base. EarnKit never holds the money: it is locked in the audited Commerce Payments escrow (AuthCaptureEscrow, ${ESCROW_ADDRESS}) with the creator as receiver: ${ESCROW_BASESCAN}
- The creator accepts, asks for one change, or declines within 48 hours. A decline, no reply or a missed due date refunds 100% automatically.
- After the post is live, the founder has 48 hours to flag a problem, then the money is released to the creator. EarnKit reviews flags within 2 days.

## Pages

- [Docs](${site}/docs): how it works, fees, your money, prices, posting rules, refunds and FAQ
- [Find creators](${site}/creators): creators on EarnKit with their reach and prices
- [Brand kit](${site}/brand): logo, colours and the "Book me on EarnKit" badge
- [Full docs as text](${site}/llms-full.txt)

## For agents

- MCP server: ${site}/mcp (no sign-in, read-only). find_creators(query, topic, max_price) lists live creators with prices and a page URL. worth(handle) returns a member's prices or an "about $X" for anyone else. Booking through agents is coming in v7.2.

## Optional

- [EarnKit on X](${X_URL}): questions by DM
`;
}
