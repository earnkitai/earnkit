# EarnKit v7: Know your worth (design)

Status: design approved by the owner on 2026-12-20 (visual mockups in `v7-mock/`, the final set is `v7-mock/every-page-v5.html`). The decisions recorded here were taken in that design session.

## 1. Intent

EarnKit becomes the place where founders pay creators on X for attention. Today these deals happen in DMs: founders guess who to ask, haggle, guess whether the reach is real, and one side takes the trust risk on payment. EarnKit turns a week of DMs into a buy button. Each creator has a price next to their real reach, and the founder's money moves only when the post is live.

Why now: building is cheap, so getting noticed is the bottleneck. Creators already sell promotion. This is an easy story to sell and to tell.

The lever: verified reach, a fixed price and escrow together make a booking as simple as checkout. Over time the record of completed deals becomes the asset nobody else has.

## 2. Goals, non-goals, anti-goals

Goals (first sellable, launchable version)
- A creator can type any handle, see a worth, claim it with X, go live with prices, and share a card.
- A founder can find a creator, book a format, pay on Base into escrow, and watch the booking to release.
- The creator can accept, suggest a change or decline. They post on X by hand and paste the link, and get paid in USDC.
- Agents can do the same through MCP: find, book (x402 or a pay link), check, worth, respond.
- Launch essentials: SEO, AEO, per-page social images, a brand kit, analytics, a public stats page, end-to-end tests.

Non-goals (v7)
- Reach guarantees or partial refunds based on performance (owner chose fixed price, option A).
- Pay-per-view, contests, open bounties, reposts or likes for pay.
- Chains other than Base. Tokens. Any part of the grant product.
- Open chat between founders and creators. "Suggest a change" with a note covers it.
- A track-record metric on pages. Owner removed "on time" and asked for no extra metrics.

Anti-goals (failure even if it works)
- Anything that looks like "an app that pays people to post" to X. EarnKit never posts for anyone and never rewards posting via the API.
- EarnKit holding founder money in a wallet it controls.
- Clutter: repeated trust copy, explanation lines, extra metrics, more than one primary action per screen.
- Prices driven by follower counts.

## 3. Constraints

- **Base only.**
  - USDC on Base (mainnet `eip155:8453`; Base Sepolia `eip155:84532` for tests).
  - Escrow uses only audited contracts: the Commerce Payments Protocol `AuthCaptureEscrow` v1.1.0 at `0xf96815976523E00e65Be8f34cA5e64b4f41EB19c` (same address on Base mainnet and Sepolia; audited by Spearbit and Coinbase Protocol Security). No custom contracts.
- **Cost discipline.**
  - Infra cost must not grow without the owner's yes.
  - Reuse the EarnKit Railway project and its Postgres (new schema `kit`).
  - One new Railway service for the preview, which becomes the production service at cutover.
  - Background jobs at most daily; time-based states are also evaluated lazily when read.
  - The X API is capped at $20 a month by a spend guard in code.
- **X rules.**
  - Paid Partnerships policy: creators post by hand with the Paid partnership label.
  - Developer Policy "Pay to engage": EarnKit must not compensate X actions through the API. EarnKit uses the API only to read public posts and metrics, read posts a creator links, and send transactional DMs from @EarnKitAI to people who use EarnKit.
  - Crypto paid partnerships are banned in the EU, UK and Australia. Docs say so.
- **Brand.**
  - Keep the designer's EarnKit wordmark and mark (`apps/frontend/app/components/ui/Logo.tsx` paths).
  - Copy: short, money first, no emojis, no em dashes, outcomes not mechanisms.
- **Process.** Every build is a version with a numbered plan, an SDD ledger, subagent tasks with spec and quality reviews, and one PR per release.
- **Production safety.**
  - earnkit.com keeps serving the current app until the owner says cut over.
  - v7 deploys to a separate preview service.

## 4. Approaches considered

| | Approach | Trade-off | Picked |
|---|---|---|---|
| Code home | **A fresh app `apps/web` in the EarnKit monorepo** that copies only what fits (logo, X OAuth pattern, MCP OAuth pattern, Postgres client) | Clean and fast to build; grant-era flags and code stay behind | Yes |
| | Build inside `apps/frontend` | Reuses more, but 570+ commits of flags, brain and grant flows slow every task | No |
| Money | **Commerce Payments escrow (audited).** Founder authorizes into the contract; EarnKit as operator captures to the creator or voids/refunds | Non-custodial, no contract writing, cents of gas. The operator role needs a lawyer's confirmation before mainnet | Yes |
| | Direct founder-to-creator payment | Simplest, but keeps the DM trust problem | No |
| | EarnKit-held wallet | Money-transmitter pattern | No |
| | 0xSplits | Splits funds to fixed recipients; no conditional release or refund | No (owner agreed) |
| X data | **X API with a spend cap** | Accurate, verifiable, about $0.06 per new lookup | Yes |
| | Grok Bot | Free for the owner but generated text, not callable from the server, terms risk | No (owner agreed) |
| Pricing | **Rate card set by creators, fixed price** | Simple; reach shown up front | Yes (owner chose A) |
| | Reach guarantee with partial refund | Stronger promise, more moving parts | Later |
| | Pay per view | Fraud and checking | No |

## 5. Product (as decided)

Two audiences, two front doors, one product.
- **Home (`/`)** talks to creators.
- **Find creators (`/creators`)** is the founder's home.
- **Docs (`/docs`)** holds the detail.
- Every creator has **`/@handle`**.
- **Brand kit (`/brand`)** serves the logo and assets.

Signed-in screens: creator home (`/home`), booking pages (`/b/<code>`), founder bookings (`/bookings`).

### 5.1 Creator journey
1. **Home.** "Know your worth." / "See what a post from you is worth, then get booked for it." A handle box sits beside the "See my worth" button.
   - Any handle can be looked up without signing in. Result in about 2 seconds.
   - A member, or a non-member who claims it, sees "$180 a post · 38,200 see a typical one" and "Claim it with X".
   - A non-member gets a rough range (for example "$280–340") and "not on EarnKit yet", plus "Invite them". Invite opens an X intent with a prefilled post tagging them and linking their claim page. Never a bookable price for a non-member.
2. **Claim it with X.** X OAuth 2.0 PKCE, scopes `users.read tweet.read`. Then the reveal: "A post from you is worth $180", "38,200 people see a typical post of yours", and three prices with minus and plus steppers (Post, Video, Podcast or Space). Then **Go live**.
3. **You're live.** The black share card (their number, handle, logo) plus **Share on X** (an X intent with prefilled text "A post from me is worth $180, apparently." and their page URL, whose social image is the card) and **Later**.
4. **A booking arrives.** It comes as a DM from @EarnKitAI plus email if they gave one, and opens `/b/<code>`. The page shows the founder name and site, a big price, a "Funded" chip with a lock, "Video · by Dec 29", the brief, then Accept, Change and Decline.
   - **Change:** pick date, price or angle, plus an optional note, then "Send to <founder>".
   - **Decline:** optional reason (Busy, Not a fit, Price); the founder is refunded at once.
5. **After accepting.** "Turn on Paid partnership when you post on X." Then the creator pastes the post link and taps "Done, it's live". The server checks the link: right author, posted after acceptance, before the deadline.
6. **First payout.** Asked only when money is ready: "Ready for you $540" plus **Get paid on Base** (create or connect a Base Account) or "Use my own wallet" (paste an address). Later payouts go automatically to that address.
7. **Creator home.** Earned total, Needs you (bookings with a deadline), your prices with Edit, and copy page link.

### 5.2 Founder journey
1. **Find creators.** Title, search ("What are you promoting?") and topic chips in one centred 640px column with one glass material. Results update as you type; "/" focuses the search. Cards show name, handle, how many see a post, and the price of a post.
2. **Creator page** `/@handle`: avatar, name, handle and bio line; "See a typical post" (median impressions) and "Engage with it" (engagement rate); three offers, each with an icon, description, price and Book. Nothing else.
3. **Book sheet** (bottom sheet on phones):
   - Format segmented control.
   - The brief, prefilled from the founder's link when given, and editable.
   - Total: price, fee (10%) and total.
   - **Pay on Base**: black button with Base's white square logo.
   - If not signed in, Continue with X comes first.
4. **Base window.** Base Account confirms with a passkey (Face ID icon) and authorizes the escrow payment.
5. **Booked.** Green tick, then three icon steps ("$594 held · on Base", "Maya accepts · by Dec 22", "Video live · by Dec 29"), "If not, it comes back to you.", Basescan and Done.
6. **Booking page.** Four icon steps (Funded, Accepted, Live, Paid in 31h), the post itself, "Saw it" (impressions) and "Clicked through" (unique clicks on the booking's short link), and Flag a problem.

### 5.3 Booking states and clocks

| State | Set by | Next | Clock |
|---|---|---|---|
| `funded` | Payment authorized in escrow | accepted, change_requested, declined, expired | Creator replies within 48h, else `expired` → void (refund) |
| `change_requested` | Creator | funded (founder approves; price difference charged or refunded), cancelled (refund) | Founder replies within 48h, else cancelled → refund |
| `accepted` | Creator | live | Post by the due date, else `missed` → refund |
| `live` | Creator pastes a valid link | released, flagged | Founder may flag within 48h, else `released` → capture to creator |
| `flagged` | Founder | released, refunded, partially refunded | EarnKit (owner) reviews within 2 days |
| `released` | Clock or review | paid out | Capture; creator payout address required (held until set) |
| `declined`, `expired`, `cancelled`, `missed`, `refunded` | — | terminal | Void/refund |

Clocks are evaluated lazily on every read of a booking, plus one daily sweep (cron service, exits after run). The escrow authorization expiry is set past the longest path, about 21 days.

### 5.4 Worth
- **Typical reach:** the median `impression_count` of the creator's last 20 original posts (no replies or reposts) from the past 90 days. Fewer than 5 posts means "not enough posts yet".
- **Engagement:** the median of (likes + reposts + replies + quotes) / impressions.
- **Price per post** = typical reach / 1000 × CPM, with a base CPM of $4.70 in config.
  - Rounded: to $5 under $100, to $10 under $1,000, to $50 above that.
  - Minimum $20.
- **Video:** 3 × post. **Podcast or Space:** 1.67 × post. Both rounded the same way.
- **Non-members:** a range of ±10% of post price, rounded, never stored as a price.
- **Cache and refresh:** the cache lasts 7 days. Members refresh when their page is viewed and the data is older than 7 days, or on demand from creator home.
- **Spend guard:** each X call adds its known cost to a monthly ledger. Over the cap, lookups for non-members stop and say "Try again tomorrow, or claim yours with X".

### 5.5 Agents (MCP)
- An MCP endpoint at `/mcp` (Streamable HTTP).
- Public tools: `find_creators(query, topic?, max_price?)` and `worth(handle)`.
- Authenticated tools (OAuth 2.1 via X sign-in, same pattern as the current EarnKit MCP):
  - `book(handle, format, brief, link?)` returns either an x402 payment requirement (agent wallets pay USDC on Base) or a pay link `/pay/<code>` for a human.
  - `bookings()`, `booking(code)`, `respond(code, accept|decline|change, …)`, `my_worth()`, `set_prices(…)`.
- x402 uses the official `@x402/mcp` wrapper. If the facilitator cannot settle into the escrow ("auth-capture" scheme not supported on the CDP facilitator), `book` returns the pay link only and x402 is used for nothing else. A spike decides this in v7.2.

### 5.6 Trust, said once
- How it works on Home: worth, then booked with the money locked on Base, then paid in USDC with no creator fees.
- Docs, "Your money": an audited contract on Base, not EarnKit; refunds by rule; Basescan links.
- No trust pills anywhere else.

### 5.7 Growth and launch essentials
- **SEO:**
  - Server-rendered pages, canonical URLs.
  - A sitemap including every live creator page.
  - robots.txt; JSON-LD (Organization and WebSite on Home, ProfilePage + Person + Offer on creator pages, FAQPage in Docs).
  - Clean titles: "Maya Chen (@maya_builds) on EarnKit: $180 a post".
- **AEO:** `llms.txt` and `llms-full.txt` describing EarnKit, prices, how booking works and the MCP tools; a plain Docs FAQ written as questions people ask assistants.
- **Social images:** a dynamic OG image per creator (the black card) and per page, made with `next/og` using Unbounded and Inter; a Twitter `summary_large_image` card on all.
- **Brand kit `/brand`:** wordmark and mark in SVG and PNG (dark and light), colours, type, a "Book me on EarnKit" badge (SVG plus an HTML snippet for bios and sites), and a downloadable zip.
- **Analytics:** a privacy-friendly first-party events table (page views, lookups, claims, go-lives, shares, books, payments) with no third-party scripts, plus a `/open` public stats page (creators live, bookings, paid out), in the open-startup style.
- **Launch hygiene:** favicons, 404 and 500 pages, fast loads (no heavy JS on public pages), phone-perfect pages, a changelog section in Docs, an error log table with a daily email digest to the owner, a feedback link to X DM @EarnKitAI.

## 6. Architecture (builder's latitude inside these lines)

- **`apps/web`:**
  - Next.js 16 and React 19 (same versions as `apps/frontend`), TypeScript.
  - Plain CSS with design tokens (no Tailwind).
  - Phosphor icons (`@phosphor-icons/react`), Unbounded + Inter via `next/font`.
- **Data:**
  - The `postgres` client against the existing Railway Postgres, schema `kit`, with SQL migrations in `apps/web/db/migrations`.
  - Tests use `postgresql://localhost:5432/earnkit_test` (schema `kit`).
- **Chain:**
  - `viem` for Base.
  - The Base Account SDK (`@base-org/account`) for the founder's passkey wallet and authorization signature.
  - The operator key is a new key generated for v7, never an exposed old key. Env `KIT_OPERATOR_PRIVATE_KEY`, testnet first; mainnet behind `KIT_CHAIN=base`.
- **X:**
  - A provider interface with a real implementation and a fixture implementation for tests and local work.
  - The real one reads with an app-only bearer token (`X_BEARER_TOKEN`, an owner step) and the user token after sign-in. DMs from @EarnKitAI use a stored account token (`X_EARNKIT_DM_TOKEN`, an owner step).
- **Email:** Resend (`RESEND_API_KEY` already set).
- **Hosting:** a new Railway service `web` in project EarnKit, with a Railway domain for the preview. Cutover to earnkit.com is an owner decision.
- **Testing:** unit and integration (`tsx --test`), Playwright end to end against a local server with fixture X and an Anvil fork of Base Sepolia for escrow, plus phone-size runs.

## 7. Versions

| Version | Scope |
|---|---|
| v7.0 Foundation | App, tokens and components, Home (lookup + results), Find creators, creator page, Docs, Brand, X sign-in + reveal + go live + share card, worth engine with spend guard, SEO/AEO/OG basics, preview deploy |
| v7.1 Booking and escrow | Book sheet, Base Account pay into escrow, booking states and clocks, accept/change/decline, post link check, release/refund, payouts, creator home, founder bookings, DMs and email |
| v7.2 Agents | MCP tools, OAuth, x402 spike and implementation or pay-link fallback |
| v7.3 Launch kit | Programmatic SEO, `/open`, analytics, error digest, full Playwright suite, performance and phone polish, mainnet switch readiness |
| v7.4 Journeys | Scripted first-run journeys for creators, founders and agents; fixes |

## 8. Owner steps (cannot be done by the builder)

1. X developer portal:
   - Add `<preview-domain>/x/callback` to the X app's callback URLs.
   - Create an app-only Bearer Token (`X_BEARER_TOKEN`) on pay-per-use billing.
   - Authorize @EarnKitAI once for DMs.
2. A lawyer confirms the escrow operator role before mainnet.
3. Fund the new operator wallet with a little ETH on Base for gas, and say "mainnet".
4. Say "cut over" to point earnkit.com at the new service. The old app keeps running on its own service until then.

## 9. Left to the builder

Component structure, file layout, exact copy within the approved lines, query design, how the escrow integration is coded within the audited contract's interface, test design, and the copy of Docs and llms files (following the copy rules).

## 10. Calls made after the builder check (builder's calls, flagged for the owner)

1. **Payout address at go-live, not at first payout.**
   - The escrow fixes the receiver when the founder authorizes. So a creator needs an address before they can be booked, unless EarnKit receives the money, which is the custody we ruled out.
   - "Go live" therefore opens one sheet: "Where should founders pay you?" with **Get paid on Base** (create or connect a Base Account with a passkey) or "Use my own wallet" (paste an address).
   - Screen 10 in the mocks becomes a payout receipt ("$540 is yours") with no setup step.
   - The Base window says "to Maya Chen" with the escrow named underneath, not "to EarnKit".
2. **Due dates are fixed per format:** Post 7 days, Video 10 days, Podcast or Space 21 days, counted from funding. The founder doesn't pick dates in v7.
   - One change request per booking; a new date may be at most 14 days later.
   - The escrow authorization expiry is funding + 45 days, longer than the longest path.
3. **Price changes and fees.**
   - A lower price means a partial capture plus a void of the rest.
   - A higher price means the founder's Approve opens the Base window again for a fresh authorization of the new total, and the old one is voided.
   - The 10% fee is taken only at capture, so every refund outcome returns 100%.
   - The fee goes to `KIT_FEE_ADDRESS`. Until the owner sets it, testnet uses the operator address. Mainnet needs the owner's address, and the old invoice wallet must never be used.
   - The operator pays gas for authorize, capture and void (cents on Base).
4. **Topics are inferred from the creator's bio and the 20 posts already fetched** (keyword match, no extra X calls), up to 3, editable in creator home. Search is plain text over name, handle, bio and topics.
5. **Each booking with a founder link gets a short link** `earnkit.com/go/<code>`, put in the brief.
   - The post check requires it when present ("Add your link: …"). If the founder gave no link, there's no clicks number.
   - Impressions are read twice: at release time and at day 7.
   - The Paid partnership label can't be checked through the API. The creator is reminded, and the founder can flag.
6. **Flags.**
   - An owner-only `/admin` page (owner X ids in `KIT_OWNER_X_IDS`) with Release and Refund. There are no partial refunds in v7.
   - If the owner doesn't decide within 2 days, nothing moves automatically. The daily digest email to the owner nags until it's decided, and warns 7 days before an escrow expiry.
7. **No "Reply" on a change request.** The founder can only Approve or Cancel, which keeps it free of chat.
8. **Notifications.**
   - X DM from @EarnKitAI first.
   - Email if the person added one (optional field in creator home and on the book sheet).
   - In the app always.
   - If a DM fails, fall back to email, then in-app.
9. **Find creators shows members only.** No seeding. Empty state: "The first creators are joining now", with a link to Home.

## 11. Why this becomes the default (owner lenses, 2026-12-20)

**Delta 4 (Kunal Shah).**
- Today a founder's deal takes about a week: find people, DM, haggle, guess whether the reach is real, someone trusts first, chase the post, chase the payment.
- On EarnKit it takes one minute: see a price next to real reach, tap Pay on Base, done. Money moves only when the post is live.
- For creators the change is from "maybe someone DMs me" to a price that founders can buy while they sleep.
- Both sides would hate going back. That is the test.

**Contrarian calls (against what competitors do).**

| They | We |
|---|---|
| Price on followers (Shoutcart: fake accounts won) | Price on median reach of real posts |
| Charge creators 10–20% (Fiverr, Collabstr) | Creators pay 0%. Founders pay 10% on top |
| Sell likes and reposts (Amps) | Never pay for actions. Reach only, labelled paid partnership |
| Self-serve marketplace with an empty search on day 1 | Start as a creator vanity tool ("know your worth") that fills supply before any founder arrives |
| Ask for a profile, portfolio and rates form | One handle, one number, one tap to claim. Prices are prefilled |
| Escrow by the platform holding money | An audited contract on Base holds it. We never touch funds |

**The secret.**
- Everyone thinks the scarce thing is creators.
- It's actually a trusted price: a number both sides accept without negotiation.
- A price only becomes trusted when it's computed by a neutral party from real reach and then cleared by completed deals.
- Every completed booking makes the next price more credible, and that record exists only on EarnKit (and onchain).

**Why it compounds (monopoly loop).**
1. **The worth card is the acquisition loop.** Creators share their number because it flatters them. Each share sends their followers, who are also creators, to type their own handle. That costs nothing per creator.
2. **Each live creator page is an SEO and agent surface.** "How much does @x charge" resolves to earnkit.com/@x, and `llms.txt` and MCP make agents book through us.
3. **Supply before demand.** The vanity loop fills the page before founders come. The first founder finds a full search, never an empty one.
4. **Deal history becomes the moat.** Completed deals, response times and real results feed better prices. A copycat can copy the UI but not the cleared prices.
5. **The default action.** "Book me on EarnKit" badges in bios turn every creator into a storefront. Once both sides expect the link, DMs feel like the slow way.

**What this changes in the build.**
- Sharing the card is the hero action after claim (v7.0).
- Invite on non-member lookups is the second loop (v7.0).
- Badges live in the brand kit (v7.0).
- Completed deals show on prices as "Booked N times" once a creator has at least 3 (v7.3). This is a cleared-price signal, not a performance metric. It's still to be weighed against the owner's "no extra metrics" rule; add it only if it doesn't clutter.
