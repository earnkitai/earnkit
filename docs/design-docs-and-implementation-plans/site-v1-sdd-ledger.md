# Site v1 ledger

Branch `site-v1-first-dollar`, from `origin/main` 12172d58. Plan: `site-v1-plan.md`. Design: `site-v1-design.md`.

## Tasks

| # | Task | Status |
|---|---|---|
| 1 | Docs, mock and assets | done |
| 2 | Old home to `/grants` | done |
| 3 | New home at `/` | done |
| 4 | Metadata, JSON-LD, share image | done |
| 5 | Sitemap, robots, llms.txt, earnkit.txt | done |
| 6 | Docs Start page at `/docs/start` | done |
| 7 | Tests | done |
| 8 | Gates and screenshots | done |
| 9 | Codebase docs and PR text | done |

## Changes after the first brief (from the owner, through the coordinator)

- Start earning opens https://x.com/jenilt. The footer X link stays https://x.com/EarnKitAI.
- The contact email j@earnkit.com goes in `/llms.txt`, `/earnkit.txt` and the Organization data only.
- New button and arrow values (gap 3px, 14px arrow, stroke 1.8; the big button 16px arrow, gap 4px).
- Block order: hero, Backed by, steps, closing scene, footer. Tiles rest dimmed and clear on hover. 80px above the
  closing scene (40px on a phone).
- On a phone one Start earning button is pinned to the bottom of the screen.
- The Start page was built at `/docs/start`.

## Review fixes

1. The footer's Privacy link is gone: `/privacy` is a 404 while the `form` flag is off. A test checks that every
   internal link on the home page is a route served with every flag off.
2. Image weight. The hero asks for 533px at 860px and under, so a phone never takes the 3200 file.

   | Screen | Hero | Pantheon | Step tiles |
   |---|---|---|---|
   | 390 wide, 1x | 800 | 700 | 1200 |
   | 390 wide, 2x | 1600 | 1400 | 1200 |
   | 390 wide, 3x | 1600 | 1400 | 1200 |
   | 1440 wide, 1x | 1600 | 1400 | 1200 |
   | 1440 wide, 2x | 3200 | 2800 | 1200 |

   The Pantheon and the step tiles are lazy. A 366px tile at 3x needs 1098 pixels; the one file is 1200.
3. On a phone the footer starts with a Docs link to `/docs`. A wide screen's footer is as the mock, less Privacy.
4. On a screen 640px high or less the pinned button is hidden and the closing scene's own button comes back.
5. Each footer link is a 44px tap target, at least 44px wide. The words keep their 28px spacing. The logo line also
   pauses on `:focus-within`.
6. `/docs/start` says setup is done with Jenil for now and links Start earning. It keeps the install link and has
   its own description.
7. The site header and footer logos, the 404's "Go home." and the prefill text are left as they are.

## Gates

| Gate | Result |
|---|---|
| `pnpm exec tsc --noEmit -p apps/frontend` | clean |
| `pnpm -s lint` | 2 errors, 2 warnings, all on main already (cron.test.ts, owner-digest.test.ts, applicants.ts) |
| `pnpm -s test` | 2618 tests, 2615 pass, 3 fail, all on main already (L1g-4, official-reader items 3 and 5) |
| `pnpm -s test:flags-on` | 2618 tests, 2615 pass, the same 3 fail |
| `next build` | passes; `┌ ○ /` (static). `/grants` static with 10 minute revalidation, `/docs/start` static |
| `next start` on 4567 | 200: `/`, `/grants`, `/docs`, `/docs/start`, `/terms`, `/programs`, `/sitemap.xml`, `/llms.txt`, `/earnkit.txt`, `/robots.txt`, `/og-home.jpg`, `/og.png`. 404: `/privacy` (the `form` flag is off). 302: `/me` |

20 new tests in `apps/frontend/lib/v5/home.test.ts`. The served `/` holds every line of the copy sheet with all
scripts removed, and no site header. The served `/grants` holds the site header and the old hero.

## Rulings taken alone

1. Investor logos are files in `public/investors/` with white fills at 50% opacity, not inline SVG with
   `currentColor`. A file loaded by `<img>` cannot take the text colour. This keeps about 120 KB out of the HTML.
2. Paintings are `<img>` tags over the pre-sized files, like the site footer, not `next/image`. The repo has a no
   image optimizer rule. The step paintings have one size each (1200px).
3. The share card is a static file, `public/og-home.jpg`, not `app/opengraph-image.tsx`. `next/og` cannot read WOFF2
   and Kaftan is in the repo as WOFF2 only. The card was rendered in a browser from `site-v1-mock/og-card.html` and
   scaled to 1200x630. It is a JPEG (108 KB); the PNG was 1.4 MB.
4. The home page has 16px of space above the hero (12px on a phone). The mock had a strip above the page, so its
   top padding was 0.
5. The nav logo is not a link, as in the mock.
6. The page renders inside the layout's one `main#content`, so it writes no `<main>` of its own. Its `<footer>` is
   inside that main, like every other page's footer.
7. The home page's internal links are plain `<a>`, not `next/link`. A client-side move from `/` would keep the empty
   header slot on the next page.
8. `/me/delete` now lands on `/grants?deleted=1` and `/me/signout` on `/grants`. Both meant the grants landing.
   `revalidateCatalog` refreshes `/grants` in place of `/`.
9. The site header and footer logos, the 404's "Go home." and the unavailable pages still link to `/`. Their HTML is
   unchanged.
10. `/grants` title: `Get funded for what you ship · EarnKit`. Description: the old one line. Card: `og.png`.
11. `/privacy` is in the sitemap only while the `form` flag serves it. It is a 404 with the flag off.
12. `applicationName` is on the home page's metadata, not the layout's. A seller's terms page (`/t/<slug>`) inherits
    the layout and must carry none of the site's marketing.
13. The Organization block drops `parentOrganization` (now `legalName`) and the old slogan and MCP line. It keeps the
    `contactPoint` and adds `email`.
14. `public/earnkit.txt` keeps its first line, `profile: ae6e24ff180d7ee8`. It is the owner's site proof from an
    earlier version. The new summary follows it.
15. `lib/brain/mcp.test.ts` pinned the whole of llms.txt to its hash at 067a2cec. It now pins the grant part, from
    its first sentence to the end, to that same hash. The grant text is unchanged byte for byte.
16. Paintings sit on layer 0, shades on 1, words on 2. With the painting on a negative layer WebKit showed a black
    block.
17. The hover effects apply only where a pointer hovers and the page is wider than 860px.
18. Under reduced motion the logo line stops, wraps and centres, and the loop copy is hidden, so no logo is cut off.
19. On a phone the hero keeps its own button and the nav keeps its own. Only the closing scene's button gives way to
    the pinned one.
20. The docs index links the Start page with the words "Start: the three steps", under the install title.
21. No art credit on the home page. The mock has none. The paintings are public domain.

## Not matched or not done

- The canonical tag reads `https://earnkit.com` with no closing slash. Next removes it. The metadata object, the
  sitemap and the JSON-LD use `https://earnkit.com/`. Both name the same address.
- The footer has no Privacy link, unlike the mock. `/privacy` is a 404 in production today (the `form` flag is off).
  See owner step 2.
- The home page's Docs pill goes to `/docs`, which is still the grant tools' install page.
- The share card cannot be redrawn by a script in the repo. Its source page is kept beside the mock.

## Owner steps

1. Start earning opens https://x.com/jenilt (your ruling). It is `START_URL` in
   `apps/frontend/lib/v5/home-copy.ts`. To open a direct message instead, give your numeric X account id. The link
   becomes `https://x.com/messages/compose?recipient_id=<id>`. Your DMs must be open to everyone for either to work.
2. Add Privacy back to the footer when `/privacy` is public (the `form` flag on, or the page made public). It is
   one line in `HOME_FOOT_LINKS`.
3. Check the share card: `apps/frontend/public/og-home.jpg`.
4. Deploy when ready. No migration and no new environment variable.

## Open owner items

- On the grant pages (`/grants`, `/programs`, `/docs`, `/terms`) the header and footer logos and the 404's "Go
  home." now lead to the new home page. Left as they are; your call.
- `/grants` has no inbound link from the new home page, by design. It is reached from the sitemap, llms.txt and
  direct links.
- The prefill text is unchanged.

## PR text

Title: Site v1: Earn your first dollar home page

### Summary

- New home page at `/`: a painted hero with its own nav, the "Backed by" line of nine investor logos, three painted
  steps (Find, Build, Sell), a closing scene and a one-line footer. It follows the approved mock.
- It is a server component with no client code. Hover effects and the moving logo line are CSS. The page reads
  complete with scripts off and stays static.
- On a phone the steps stack, the footer starts with a Docs link, and one Start earning button is pinned to the
  bottom of the screen. On a short screen the closing scene's own button shows in its place.
- A phone takes the 1600 hero file at most. The 3200 file is for wide 2x screens.
- The footer is Tokenfi Inc., Terms, X, LinkedIn. No Privacy link: `/privacy` is a 404 while its flag is off.
- Every Start earning button goes to `START_URL` (https://x.com/jenilt).
- New page `/docs/start`: three setup steps, done with Jenil for now, linked from the docs.

### What moved

- The old home page is at `/grants`, unchanged, with the site header and footer and its own title and canonical.
- `/me/delete` and `/me/signout` now land on `/grants`. The catalog refresh revalidates `/grants`.
- Nothing changed in find, track, record, screen, `/me`, `/programs`, `/mcp`, `/oauth` or the brain tools.

### SEO and agent files

- Home metadata: title "EarnKit: Earn your first dollar", the new description, canonical, Open Graph and X card,
  robots index. The layout's defaults say the same.
- New share card `public/og-home.jpg` (1200x630). Grant pages keep `og.png`.
- JSON-LD: one Organization block on every page (EarnKit, Tokenfi Inc., X, LinkedIn, contact email) and one WebSite
  block on the home page.
- Sitemap: `/`, `/grants`, `/programs`, `/docs`, `/docs/start`, `/terms`, the guides, and `/privacy` while its flag
  is on.
- `/llms.txt` and `/earnkit.txt` open with the new direction, then keep the grant tools in their own part.

### Tests and gates

- 20 new tests in `lib/v5/home.test.ts`. Existing tests updated only where the move required it.
- tsc clean. Lint: 2 errors and 2 warnings, all on main already.
- `pnpm test` and `pnpm test:flags-on`: 2618 tests, 2615 pass. The 3 failures are on main already.
- `next build` passes and `/` is static. Pages checked on `next start` with curl and screenshots at 1440 and 390.

### Owner steps

1. Give your numeric X account id if Start earning should open a direct message. Keep your DMs open to everyone.
2. Add Privacy back to the footer when `/privacy` is public.
3. Check the share card, then deploy. No migration and no new environment variable.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

## v1.1: phone fixes and a pattern closing scene

Branch `site-v1-1-phone-fixes`, from main at ea8d14fa (PR #233). The owner read the live page on his iPhone. The
updated mock (`site-v1-mock/mock.html`) is the spec for items 2, 3 and 5.

| # | Item | State |
|---|---|---|
| 1 | No pinned phone button: the element, its CSS, the short-screen block, the print rule and the extra bottom padding are gone. The closing scene's button shows at every width. | done |
| 2 | Closing scene without a painting: dark tile `#0C0F1B`, warm glow from the bottom, inset hairline, dot grid on `::before` with a mask. 440px tall, 380px on a phone. Values as the mock. | done |
| 3 | "Ready when you are." never leaves one word alone: `text-wrap: balance`, and on a phone `max-width: 7.5em` so it breaks "Ready when / you are." without balance. Seen at 390 and 360. | done |
| 4 | "Backed by" in small capitals by CSS: 12px, weight 500, 0.14em, uppercase, the same muted colour. The copy constant is unchanged. | done |
| 5 | Phone footer: one centred column, the links row first (Docs, Terms, X, LinkedIn), "Tokenfi Inc." under it. 44px tap targets kept. Desktop unchanged. | done |
| 6 | Phone hero at 390: the logo and the nav button are centred on one line; both sit 36px from the screen edge; the hero button is 40px above the block's bottom edge. | done |

### v1.1 rulings taken alone

- The dot grid is layer 1 and the words layer 2, not the mock's `z-index: -1`: the page's rule is no negative layer
  (WebKit drew a block's fill over one). The look is the same.
- Phone nav padding is now `20px 24px 0` (was `20px 20px 0 24px`), so the logo and the button have equal margins.
  The mock still has the old value.
- Phone footer links are 12px apart on each side (the mock's value) inside 44px targets; the gap between the two
  rows is 4px because the 44px row already carries its own space.
- `CLOSE_SRCSET` and `CLOSE_SIZES` are removed. The Pantheon files stay in `public/art`: the site footer on the
  other pages uses them, and a test checks that.

### v1.1 gates

| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| lint | 2 errors, 2 warnings, all on main before this work (cron.test.ts, owner-digest.test.ts, applicants.ts) |
| `pnpm test` | 2620 tests, 2617 pass, 3 fail (the 3 known on main: L1g-4, official-reader items 3 and 5) |
| `pnpm test:flags-on` | 2620 tests, 2617 pass, the same 3 fail |
| `next build` | passes; `/` is static |
| `home.test.ts` | 22 tests, all pass |
| Screens | 390 top, 390 bottom, 360 bottom and 1440 closing scene looked at in WebKit at 2x |

### v1.1 PR text

**Title:** Site v1.1: phone fixes and a pattern closing scene

#### Summary

- The pinned phone button is gone. Start earning is on the page three times at every width: nav, hero, closing scene.
- The closing scene has no painting. It is a dark tile with a warm glow from the bottom and a dot grid that fades upward.
- "Ready when you are." breaks as "Ready when / you are." on a phone. No word sits alone.
- The "Backed by" label is small capitals.
- The phone footer is one centred column: the links, then Tokenfi Inc.
- The phone nav has equal margins left and right.

#### Tests and gates

- `home.test.ts`: 22 tests. New: exactly three Start earning links, no `fd-pin` anywhere, no image in the closing
  scene, the pattern's values, the label rule, the centred phone footer.
- Full suite, flags off and on: 2620 tests, 2617 pass. The 3 failures are on main already.
- `tsc` clean, `next build` passes, lint unchanged from main.

#### Owner steps

1. Deploy. No migration and no new environment variable.
2. Open the page on the iPhone and check the closing scene and the footer.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

## v1.2: Alliance logo

Branch `site-v1-2-alliance-logo`, from main at 8f8f399a (PR #234). The investor DeFi Alliance is now called
Alliance.

| # | Item | State |
|---|---|---|
| 1 | New file `public/investors/alliance.svg`: their current wordmark, white fill, viewBox `0 0 145 17`, no script and no outside link. `defi-alliance.svg` is deleted. | done |
| 2 | `HOME_INVESTORS` entry: name `Alliance`, file `alliance`, 119.4 by 14. Still 8th of 9. | done |
| 3 | `home.test.ts` reads the new name and height. | done |

### v1.2 rulings taken alone

- Height 14px. Its letters are then about 10.5px tall, close to Scalar Capital's. At 16px the mark was the widest
  on the line after Scalar Capital and looked heavier than Block0 next to it.
- The mock (`site-v1-mock/mock.html`) still draws the old mark inline. Its notes do not name the investor, so the
  mock is left as it is. The page is the truth for this logo.

### v1.2 gates

| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| `pnpm test` | 2620 tests, 2617 pass, 3 fail (the 3 known on main: L1g-4, official-reader items 3 and 5) |
| `next build` | passes; `/` is static |
| Served page | `/investors/alliance.svg` is 200, `/investors/defi-alliance.svg` is 404, the page names only the new file |

## v1.3: the hero opens full screen and settles into its card

Branch `site-v1-3-hero-scroll`, from main at af37527a (v1.2). Owner-approved. The reference is the mock's round 9
rules (`site-v1-mock/mock.html`, copied again).

| # | Item | State |
|---|---|---|
| 1 | One block at the end of `home.css`, inside `@supports (animation-timeline: scroll())` and `@media screen and (prefers-reduced-motion: no-preference)`. Outside it the hero is the v1 card. Print is the card. | done |
| 2 | Hero: edge to edge, `100svh`, a `clip-path` from `inset(0 round 0)` to the card (16px, 48px corners; 12px, 36px on a phone) over scroll 0 to 420px. The page's top space is 0 in this mode. | done |
| 3 | The nav and the words do not move: the hero's padding is the card's final inset. | done |
| 4 | The painting drifts (`object-position` 30% to 38%) and the shade goes 0.86 to 1 on the same timeline. | done |
| 5 | No sideways scroll. | done, by a different route than the mock (below) |
| 6 | `HERO_SIZES` is `(max-width: 860px) 533px, 100vw`. The preload follows it (React writes it from the img). | done |
| 7 | No script, no client component. Everything under the hero is unchanged. | done |

### v1.3 rulings taken alone

- No `100vw` and no `html { overflow-x: clip }`. `100vw` includes a classic scrollbar, which would cut the card's
  right edge and shift the words. Instead, in the guarded block the page wrapper is full width and each block
  under the hero takes the side margin. Widths are percentages of the wrapper, so a scrollbar cannot matter.
- The hero also takes the card's top inset as top padding, so the nav sits exactly where it sits today (57px from
  the top at 1440, 43px at 390), not 16px higher.
- The hero has `background: none` in the guarded block. With its black fill, Chromium left a see-through wedge
  outside the clip's bottom corners once the scroll passed 420px. Found in screenshots, fixed, checked again.
- The media guard is `screen and (prefers-reduced-motion: no-preference)`, so print never takes the block.
- A wide 1x screen (over 1600px) now takes the 3200 file, also where the browser shows the card only. `sizes`
  cannot depend on `@supports`.

### v1.3 checks

| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| `pnpm test` | 2621 tests, 2617 pass, 4 fail. None in this work: the 3 known (L1g-4, official-reader items 3 and 5) and `lib/brain/offer.test.ts` "sensitive_data goes from false to true", which fails the same way on origin/main here |
| `home.test.ts` | 23 tests, all pass |
| `next build` | passes; `/` is static |
| Chromium 158 (headless, through Playwright) at 1440, 1920, 390, 360, 320 and scroll 0, 200, 420, 900 | logo, nav button, `h1` and hero button keep the same x at every scroll position, and match the card's positions (120 and 1344 at 1440; 360 and 1584 at 1920; 36 and 354 at 390). The clip reads `inset(0px)` at 0 and `inset(16px side 0px round 48px)` at 420. `scrollWidth` equals the screen width at every size |
| Reduced motion (emulated) at 1440, 1920, 390 | the v1 card: hero at 56,16 to 1384,736 at 1440 |
| Brave 158 (headless), every screenshot at scroll 0 to 600 and back | no see-through pixel |
| Not checked | Safari and a phone in hand. A browser with a classic scrollbar (the headless browsers use overlay scrollbars); the layout uses no `100vw`, so it does not depend on one. Firefox (takes the card) |

### v1.3 PR text

**Title:** Site v1.3: the hero opens full screen and settles into its card

#### Summary

- The hero opens edge to edge and one screen tall. Over the first 420px of scroll it settles into today's rounded card.
- CSS only: a `clip-path` on a scroll timeline. No script and no client component.
- The nav, the words and the buttons do not move while it settles.
- The painting drifts a little and its shade deepens as it settles.
- Browsers without scroll timelines, reduced motion and print get today's card, unchanged.
- The hero image now asks for the full screen width, so a 1440 screen at 2x takes the 3200 file. A phone still takes 1600 at most.

#### Tests and checks

- `home.test.ts`: 23 tests. New: the scroll rules exist only inside both guards, the card rules outside are unchanged, no script, no `vw` in the styles, the image maths.
- Full suite: 2621 tests, 2617 pass. The 4 failures are on main already.
- `tsc` clean, `next build` passes.
- Measured in headless Chromium at five widths and four scroll positions: same x for the nav and the words, no sideways scroll.

#### Owner steps

1. Deploy. No migration and no new environment variable.
2. Open the page in Safari and on the iPhone, and scroll the first screen slowly.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
