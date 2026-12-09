# Site v1 plan

Design: `site-v1-design.md`. Ledger: `site-v1-sdd-ledger.md`.

1. Docs first: design, plan, ledger. Add the mock, the step paintings and the investor logos to the repo.
2. Move today's home page to `/grants`: the page, its metadata, the delete and sign-out redirects, the catalog
   revalidation, the tests that render the old home.
3. The new home page at `/`: copy file with `START_URL`, the view, the icons, `home.css`, the empty header slot.
4. Metadata: home metadata, layout defaults, the Organization and WebSite JSON-LD, the share image.
5. Sitemap, robots.txt, `/llms.txt`, `/earnkit.txt`.
6. Docs "Start" page: only if small. Otherwise defer in the ledger.
7. Tests for the home page, the move, the metadata and the agent files.
8. Gates: tsc, lint, test, test:flags-on, `next build`, `next start`, curl checks, screenshots at 1440 and 390.
9. Update `architecture-guide.md` and `code-map.md`. Write the PR text into the ledger.
