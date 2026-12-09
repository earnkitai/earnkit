# Site v1: Earn your first dollar

## Intent

EarnKit's home page says one new thing: an AI team that helps a founder find an idea, build it and sell it, to earn a
first dollar. The page is a painting, one line, three steps, the investors and one button. The grants product stays
as it is and moves to `/grants`.

## The approved mock

`site-v1-mock/mock.html` is the spec. The top `<main class="site">` is the page at real size. The notes under it hold
the rules, the copy and the decisions. The owner approved round 7.

## The page

| Block | What it is |
|---|---|
| Hero | Eckersberg's Colosseum arches, dimmed on the left. Floating nav: logo, glass Docs pill, white Start earning button. One `h1`, one sentence, one button. It opens edge to edge and one screen tall, and settles into its rounded card over the first 420px of scroll (v1.3). |
| Backed by | The label in small capitals (v1.1). One moving line of nine logos. It pauses on hover. Soft faded edges. |
| Steps | Three painted tiles: Find, Build, Sell. Each has a glass icon circle, a name and one sentence. A tile rests slightly dimmed. The pointed tile widens, comes to full colour and its circle glows. |
| Close | 80px of space, then a dark tile with a warm glow from the bottom and a fading dot grid (v1.1: no painting). "Ready when you are." and the button. The line never leaves one word alone. |
| Footer | "Tokenfi Inc." left. Terms, X, LinkedIn right. On a phone, one centred column: Docs, Terms, X, LinkedIn in a row, the company under it (v1.1). No Privacy link until `/privacy` is public. |

## Decisions from the mock's notes

- The button opens the owner's X account, https://x.com/jenilt (owner ruling). A direct-message link needs his
  numeric account id. One constant, `START_URL`, feeds all three buttons. The footer's X link is EarnKit's account.
- The contact email, j@earnkit.com, is in `/llms.txt`, `/earnkit.txt` and the Organization data only. It is not in
  the page's visible words.
- No price on the page.
- Today's home page moves to `/grants`. The home page does not link to it.
- No founder section. No product cards. No live panel until its numbers are above zero.
- Nine investor logos, without Cooper Turley.
- Text: white for headings, 88% white for sentences on art, 50% white for labels and logos.
- Kaftan for the hero line, the step names and the closing line. Funnel Sans for the rest.
- Type sizes 14, 15, 18, 21, 44, 56, 76. Corners 40 for tiles, 48 for the two scenes.
- Five things move: the pointed step widens, its icon glows, the button arrow slides, the logo line drifts, and
  the hero settles into its card as the page scrolls (v1.3). All stop under `prefers-reduced-motion`. The hero's
  move also needs a browser that can tie an animation to scroll; elsewhere the hero is the card from the start.
- Phone (860px and under): steps stack, the hero line is 46px, the words sit at the bottom of the painting, the
  nav shows the logo and the button only, each 24px from the block's edge.
- No button is pinned to the screen (v1.1 removed it). Start earning is in the nav, the hero and the closing scene.

## Every word on the page

| Where | Copy |
|---|---|
| Nav | EarnKit logo, Docs, Start earning |
| Hero | Earn your first dollar. |
| Under hero | An AI team that finds the idea, builds it and sells it with you. |
| Button | Start earning |
| Investors | Backed by |
| Steps | Find. What people will pay for. Build. The smallest version of it. Sell. To the first people who need it. |
| Close | Ready when you are. Start earning |
| Footer | Tokenfi Inc., Terms, X, LinkedIn. On a phone: Docs, Terms, X, LinkedIn |

The mock's table still lists Privacy in the footer. The link was removed after review because `/privacy` is a 404
while the `form` flag is off.

## How it is built

- `app/page.tsx` renders `FirstDollar` (`app/components/home/`). It is a server component with no client code. The
  hover effects and the moving line are CSS (`app/home.css`, loaded by the root layout). The page reads nothing, so
  it is static.
- The site header is not on `/`: `app/@header/page.tsx` renders nothing in the layout's header slot. The site
  footer is rendered by each page, so the home page simply does not render it.
- The home page's internal links are plain `<a>` tags. A client-side move from `/` would keep the empty header slot
  on the next page; a full page load does not.
- Paintings are `<img>` tags with the size variants already in `public/art`, like the site footer. The hero is
  preloaded and eager, the rest are lazy. No image optimizer.
- Investor logos are files in `public/investors/` with white fills, shown at 50% opacity, with alt text. This
  keeps about 120 KB of path data out of the HTML.
- `/grants` (`app/grants/page.tsx`) renders the old home (`HomeView`) with the site header and footer and its own
  metadata.

## Search engines, answer engines and agents

- Home metadata: title "EarnKit: Earn your first dollar", description "An AI team that finds the idea, builds it and
  sells it with you.", canonical `https://earnkit.com/`, Open Graph and X card, robots index.
- A new share image, `public/og-home.jpg` (1200x630): the hero painting, the left gradient, the logo and the hero
  line in Kaftan. `/grants` and the other pages keep `og.png`.
- JSON-LD: one Organization block in the layout (EarnKit, legal name Tokenfi Inc., X and LinkedIn) and a WebSite
  block on the home page.
- `sitemap.xml` lists `/`, `/grants`, `/programs`, `/docs`, `/docs/start`, `/terms` and the program guides, and
  `/privacy` only while its flag serves it.
- `/llms.txt` and `/earnkit.txt` open with the new direction, then keep the grant tools in their own section.

## Out of scope

- The chat or DM flow behind the button.
- Prices, customers, results or any claim of autonomy.
- A live panel of EarnKit's own run.
- Changes to find, track, record, screen, `/docs`, `/me`, `/programs`, `/mcp`, `/oauth` or the brain tools.
- A redesign of `/grants`, the site header or the site footer.
