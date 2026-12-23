import { EXAMPLE } from './docs-copy';
import { WORTH } from './worth/config';
import { ESCROW_ADDRESS, ESCROW_BASESCAN, X_URL } from './site';

/** /llms.txt in the llmstxt.org format: H1, a quoted summary, then sections of links. */
export function llmsTxt(site: string): string {
  return `# EarnKit

> Know your worth. EarnKit shows creators on X what a sponsored post from them is worth, based on how many people see their posts, and lets founders request them for it. Payment is USDC on Base, locked in an audited escrow contract until 24h after the post goes live. Creators pay no fees; founders pay 10% on top, and a founder's first booking has no fee.

## How worth is worked out

- Typical reach: the median views of a creator's last ${WORTH.postsConsidered} original posts from the past ${WORTH.windowDays} days (no replies or reposts). Fewer than ${WORTH.minPosts} posts means not enough data yet.
- Price of a post: typical reach / 1,000 x $${WORTH.cpm.toFixed(2)}, rounded to $5 under $100, $10 under $1,000 and $50 above that. Minimum $${WORTH.minPostPrice}, or $${WORTH.minQuotePrice} for a quote post.
- Example: ${EXAMPLE}
- Creators can set their own prices after that. Creators not on EarnKit show a rough range only, never a bookable price.

## Formats and fees

- Post: a post on the creator's timeline.
- Video: the creator records and posts a video. ${WORTH.videoMultiplier} x the post price.
- Quote post: a quote of the founder's post on X, with the creator's take. ${WORTH.quoteMultiplier} x the post price, minimum $${WORTH.minQuotePrice}. The founder pastes the link to their post.
- Podcast or Space: a mention on their show. ${WORTH.podcastMultiplier} x the post price. Off unless the creator turns it on.
- Post date: the founder picks one, 3 to 30 days out. The creator can accept it or counter once with another.
- Creators pay 0%. Founders pay 10% on top, taken only when the money is released, so every refund is 100%. Your first paid booking has no fee.
- Posts carry X's Paid partnership label. X does not allow crypto paid partnerships in the EU, the UK or Australia.

## Booking and escrow on Base

- Request a creator. Pay only after they say yes. A founder picks a creator and a format, writes a brief and sends a request. The creator accepts, counters once or declines. The founder then pays on Base. The creator posts on X and pastes the link. EarnKit reads the post, never writes it.
- Your money sits in an audited escrow on Base. EarnKit never holds it: it is locked in the Commerce Payments escrow (AuthCaptureEscrow, ${ESCROW_ADDRESS}) with the creator as receiver: ${ESCROW_BASESCAN}
- The creator is paid 24h after the post goes live. If the post is gone, you get it back.
- No answer in 72h, or no payment in 48h after a yes: the request closes, nothing is charged.
- Make an offer to anyone on X, even if they aren't on EarnKit yet. They have 7 days to answer.
- Once a creator is paid, the booking page shows a public receipt: who, what and the Basescan link. Never the brief.
- If the creator is on EarnKit with a saved wallet, the founder can sign ahead; the money moves only when they say yes.
- Until it is paid out, the founder can flag a deleted post, a missing must-have or the wrong account. EarnKit reviews flags within 2 days.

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
