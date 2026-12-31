import { INTRO_PRICE } from './intro-terms';
import { WORTH } from './worth/config';
import { ESCROW_ADDRESS, ESCROW_BASESCAN, X_URL } from './site';

const POSTS = `## Posts: reach and prices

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

`;

/** /llms.txt in the llmstxt.org format: H1, a quoted summary, then sections of links. */
export function llmsTxt(site: string): string {
  return `# EarnKit

> Founders pay creators on X to post about what they're launching, at the price each creator sets. Asking is free; the founder pays only after a yes, in USDC on Base, locked in an audited escrow contract. The creator is paid 24 hours after the post goes live and gets their whole price; the founder pays 10% on top. Some creators take 15 minute video calls too.

${POSTS}## Calls

- Who: people who set up calls with their X account. Each page shows what they can be booked for, what they don't take calls for, and their price for 15 minutes ($50 to $100,000).
- Cost: the person's price plus 25%. A $200 call costs the founder $250 and the person gets $200. The fee is taken only when the person is paid, so every refund is the full amount.
- Asking: free. The person has 72h to say yes, no or suggest one other price (the founder has 48h to answer that). After a yes, the founder has 48h to pay. Otherwise the request closes and nothing is charged.
- Time: after paying, the founder gets the person's booking link, books there and enters the time on EarnKit. 14 days to pick a time, up to 30 days after the payment. No time after 14 days: full refund.
- Moving: at least 24h notice, 5 moves a side. The founder can move it until 24h before it starts, the person until it starts.
- Calling off: the person any time before it starts, with a full refund right away. The founder until 24h before it starts (until it starts when the person picked the time), with a full refund after 24h. When the call was less than 48h away, the refund comes 24h after it would have ended.
- Payout: 24h after the call ends, or as soon as the founder says it went fine.
- No-show: either side can report it until 24h after the call ends, and the other has 24h to answer. EarnKit decides when they disagree, and in some cases when there is no answer. No decision within 7 days: the founder is refunded in full.
- EarnKit does not host or record calls. The booking link is never public.

## Pages

- [Docs](${site}/docs): paid posts, prices, refunds, then calls and FAQ
- [Find creators](${site}/creators): creators on EarnKit with their reach and prices
- [For creators](${site}/creators/join): get paid to post on X
- [Find people](${site}/people): who takes calls, with what they talk about and their price
- [Brand kit](${site}/brand): logo, colours and the "Book me on EarnKit" badge
- [Full docs as text](${site}/llms-full.txt)

## For agents

- MCP server: ${site}/mcp (no sign-in, read-only). find_creators(query, topic, max_price) lists live creators with prices and a page URL. Booking through agents is coming next.

## Optional

- [EarnKit on X](${X_URL}): questions by DM
`;
}

/** The same while intros are on (introsOn). */
export function introsLlmsTxt(site: string): string {
  return `# EarnKit

> EarnKit introduces founders to people who already want what they build. Asking is free. A meeting is $${INTRO_PRICE}, paid only after that person said yes, and all of it comes back if they're not the right person or the two don't meet. Creators on X set their price for sponsored posts too.

## Intros

- Who: a founder says who they'd love to meet (startup founders, crypto founders, developers, AI teams, marketing teams, online stores, or their own words), which one they are, what they build and what they need. With an X account or an email address.
- How: EarnKit finds someone who fits and asks them first. After a yes the founder sees what they do and the size of their team, and, if they need what the founder builds, that and when they're choosing, and decides. Once paid, the founder sees who it is, and EarnKit introduces the two by email.
- Cost: free to ask, and free for the person met, who is never paid. $${INTRO_PRICE} a meeting for the founder, by card.
- Money back: all of it, when it's not the right person or the two don't meet. When the two don't meet, EarnKit asks the other person first, which takes at most 3 days. The first refund then goes out by itself, unless that person says they met or can't be asked; that, and any later refund, gets a look first. Also all of it when that person stops EarnKit's emails before the introduction and the founder asks for it. Banks usually take 5 to 10 business days.
- Times: 7 days to answer, then 7 days to pay. Otherwise the intro closes and nothing is charged.
- Private: a founder never learns who said no or didn't answer. Nobody is shown on EarnKit unless they turned that on and EarnKit had a look.
- Nobody is promised a customer: a yes is a yes to meeting.

${POSTS}## Pages

- [Get an intro](${site}/intro): say who you'd love to meet
- [Docs](${site}/docs): intros, price, refunds, what each side sees, then paid posts and FAQ
- [Creators](${site}/creators): creators on X with their reach and prices
- [For creators](${site}/creators/join): set your price for posts
- [Brand kit](${site}/brand): logo, colours and the "Book me on EarnKit" badge
- [Terms](${site}/terms) and [Privacy](${site}/privacy)
- [Full docs as text](${site}/llms-full.txt)

## For agents

- MCP server: ${site}/mcp (no sign-in, changes nothing). get_intro(meet, kind, builds, needs) returns a link to the form with the answers filled in, which the person checks and sends themselves. find_creators(query, topic, max_price) lists live creators with prices and a page URL.

## Optional

- [EarnKit on X](${X_URL}): questions by DM
`;
}
