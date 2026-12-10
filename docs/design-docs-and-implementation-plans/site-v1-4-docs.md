# Site v1.4: the docs match the product

Date: 2026-12-10. Branch `site-v1-4-docs`.

## Problem

The home page became "Earn your first dollar" (site v1), but `/docs` still showed the grant tool's install flow in
the old look. The owner: "the docs page is entirely old in every way."

## Decisions

1. `/docs` is the guide to the product for a non-technical founder, in the home page's look. It reuses `home.css`
   (`fd-site`, `fd-nav`, `fd-btn`, `fd-art`, `fd-foot`), the home page's `StartButton` and footer, and the hero
   painting as a short head tile. New rules are `fd-doc-*` in the same file. No client code.
2. The copy says outcomes, never mechanisms, and only what is true on 10 December 2026: one brief a day through the
   founder's own assistant (Grok Bot only), the founder edits and sends, EarnKit keeps the record and reads payments
   from Stripe, setup with Jenil on calls, a free first cohort of 10 from Monday 21 December 2026, live since
   9 December 2026 with the founder as its first user and no customers yet. All of it is in `lib/v5/docs-copy.ts`.
3. The grant tool's docs moved to `/grants/docs` with their components and style unchanged. The only edit: the link to
   the old Start page is gone.
4. `/docs/start` is folded into the page: it redirects to `/docs#start` ("How to start"). `START_DOC` is deleted.
5. Old links must not dead-end. Everything in the code that meant the install docs now points at `/grants/docs`. For
   links already out in the world (an old user agent in a site's logs, an agent's cached copy of llms.txt), the new
   `/docs` ends with "The grant tool", whose three rows carry the old anchors `install`, `record` and `verifier` and
   link to the same anchor on `/grants/docs`.
6. Frozen text stays. llms.txt's grant part is pinned byte for byte (`lib/brain/mcp.test.ts`), so its line
   "Every agent's steps: https://earnkit.com/docs#install" is unchanged and is served by the `install` row. No string
   `find` or `track` returns named `/docs`, so none changed.
7. llms.txt's new part keeps its rule (no grants, prices or customers claimed there): it only swaps the Start page
   line for one line that names the guide. `/earnkit.txt` does the same and its install steps go to `/grants/docs`.

## Repointed to /grants/docs

`INSTALL_HREF` (every install action), `/install`, the `/me` gate's three redirects and the two `/me` pages'
redirects, the site header's and footer's Docs link, `VERIFIER_UA` and `VERIFIER_BROWSER_UA`, the screen tool's
reviewer-access line, `/earnkit.txt` install steps, the sitemap (new entry), two repro scripts.

## Left as they were

The home page's Docs pill and phone footer link (`/docs`, now the guide), llms.txt's pinned grant line, the unused
`DOCS` constant in `app/lib/links.ts`.

## Open

- The answers to "What is Grok Bot?" and "Can I stop?" are the thinnest: the brief gave no more facts. The owner
  should confirm or replace them.
- The preview was taken with WebKit, not Chrome.
