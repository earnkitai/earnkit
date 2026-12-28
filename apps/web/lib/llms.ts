import { WORTH } from './worth/config';
import { ESCROW_ADDRESS, ESCROW_BASESCAN, X_URL } from './site';

/** /llms.txt in the llmstxt.org format: H1, a quoted summary, then sections of links. */
export function llmsTxt(site: string): string {
  return `# EarnKit

> Founders book 15 minute one to one video calls with founders, operators, investors and others who take them, at the price each person sets. Asking is free; the founder pays only after a yes, in USDC on Base, locked in an audited escrow contract until after the call. The person gets their whole price; the founder pays 25% on top. Creators on X set their price for sponsored posts too.

## Calls

- Who: people who set up calls with their X account. Each page shows what they can be booked for, what they don't take calls for, and their price for 15 minutes ($50 to $100,000).
- Cost: the person's price plus 25%. A $200 call costs the founder $250 and the person gets $200. The fee is taken only when the person is paid, so every refund is the full amount.
- Asking: free. The person has 72h to say yes, no or suggest one other price (the founder has 48h to answer that). After a yes, the founder has 48h to pay. Otherwise the request closes and nothing is charged.
- Time: after paying, the founder gets the person's booking link, books there and enters the time on EarnKit. 14 days to pick a time, up to 30 days after the payment. No time after 14 days: full refund.
- Moving: at least 24h notice, 5 moves a side. The founder can move it until 24h before it starts, the person until it starts.
- Calling off: the person any time before it starts, with a full refund right away. The founder until 24h before it starts (until it starts when the person picked the time), with a full refund after 24h. When the call was less than 48h away, the refund comes 24h after it would have ended.
- Payout: 24h after the call ends, or as soon as the founder says it went fine.
- No-show: either side can report it until 24h after the call ends, and the other has 24h to answer. EarnKit decides when they disagree, and in some cases when there is no answer. No decision within 7 days: the founder is refunded in full.
- EarnKit does not host or record calls. The booking link is never public.

## Posts: reach and prices

- Typical reach: the median views of a creator's last ${WORTH.postsConsidered} original posts from the past ${WORTH.windowDays} days (no replies or reposts). Fewer than ${WORTH.minPosts} posts means not enough data yet.
- Prices: each creator sets their own for each format. EarnKit never sets or suggests one. Minimum $${WORTH.minPostPrice}, or $${WORTH.minQuotePrice} for a quote post.
- A format with no price is off. Only the price of a post is needed to go live.
- Someone not on EarnKit has no price: a founder makes them an offer.

## Posts: formats and fees

- Post: a post on the creator's timeline.
- Video: the creator records and posts a video.
- Quote post: a quote of the founder's post on X, with the creator's take. The founder pastes the link to their post.
- Podcast or Space: a mention on their show.
- Post date: the founder picks one, 3 to 30 days out. The creator can accept it or counter once with another.
- Creators pay 0%. Founders pay 10% on top, taken only when the money is released, so every refund is 100%. A founder's first paid post booking has no fee.
- Posts carry X's Paid partnership label. X does not allow crypto paid partnerships in the EU, the UK or Australia.

## Posts: booking and escrow on Base

- Request a creator. Pay only after they say yes. A founder picks a creator and a format, writes a brief and sends a request. The creator accepts, counters once or declines. The founder then pays on Base. The creator posts on X and pastes the link. EarnKit reads the post, never writes it.
- Your money sits in an audited escrow on Base. EarnKit never holds it: it is locked in the Commerce Payments escrow (AuthCaptureEscrow, ${ESCROW_ADDRESS}) with the creator as receiver: ${ESCROW_BASESCAN}
- The creator is paid 24h after the post goes live. If the post is gone, you get it back.
- No answer in 72h, or no payment in 48h after a yes: the request closes, nothing is charged.
- Make an offer to anyone on X, even if they aren't on EarnKit yet. They have 7 days to answer.
- Once a creator is paid, the booking page shows a public receipt: who, what and the Basescan link. Never the brief.
- If the creator is on EarnKit with a saved wallet, the founder can sign ahead; the money moves only when they say yes.
- Until it is paid out, the founder can flag a deleted post, a missing must-have or the wrong account. EarnKit reviews flags within 2 days.

## Pages

- [Docs](${site}/docs): calls, prices, times, calling off, refunds, then paid posts and FAQ
- [Find people](${site}/people): who takes calls, with what they talk about and their price
- [Find creators](${site}/creators): creators on EarnKit with their reach and prices
- [Brand kit](${site}/brand): logo, colours and the "Book me on EarnKit" badge
- [Full docs as text](${site}/llms-full.txt)

## For agents

- MCP server: ${site}/mcp (no sign-in, read-only). find_creators(query, topic, max_price) lists live creators with prices and a page URL. Booking through agents is coming next.

## Optional

- [EarnKit on X](${X_URL}): questions by DM
`;
}
