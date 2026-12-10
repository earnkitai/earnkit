# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v2-2-plan.md

Design: `brain-v2-design.md`. Branch `brain-v2-2` from origin/main (Brain v2.1 live). One PR. Flag `brain` stays
owner only. Every dispatch carries `DATABASE_URL=postgresql://localhost:5432/earnkit_test`. Tests first.

## Tasks

| # | Task | Status | Tests | Commit |
|---|---|---|---|---|
| 0 | Security fixes of v2.1 (coordinator) | done | people, guards, schema | 61da7529, daaba44e |
| 1 | Plan and ledger | done | | cb1e5f4f |
| 2 | Deletions and the lane order | done | usage, day, guards | 56adb0d6 |
| 3, 6 | Materials: schema, the event, the reply, the orders | done | materials | d78fdb84 |
| 4, 5 | Kinds post, comment, application; the content order and brief | done | content | 478e3164 |
| 7 | Grants | done | grants | b44b328d |
| 8, 9 | Room, usage order, record read, samples and budgets | done | room, budget | 2a728a44 |
| 10 | Tool text | done | mcp, budget | 9ef9b85c |
| 11 | Hostile bot tests | done | hostile | 4394d699 |
| 12 | Docs, routine, gates | done | all gates | f0333363 |
| R | Independent review: ten fixes | done | grants, content, materials, guards, schema, hostile, room | see below |

## Security fixes of v2.1 (task 0, reported apart)

1. `people.ts`: `paid` never counts as an approval. A first message is drafted or recorded as sent only for a
   person with `approved_at` and `approved_call` set by an earlier report. Status is not read for this. Follow-up
   and reply paths were checked: they need a recorded sent message and a reported reply, not an approval. Commit
   61da7529.
2. `guards.ts` `person()`: `www.`, `mobile.` and `m.` are cut only from a URL or host form (a scheme, or a `/`
   with no `@` before it). An email local part and a bare handle keep them. The SQL copy in `schema.sql` has the
   same rule and the test that compares the two still runs. Commit 61da7529.
3. The follow-up that matched rows in v2.1's stored form (`legacyPerson`, daaba44e) was removed after the review
   (review item 9). The coordinator checks production for skipped or sent people rows at deploy and handles any by
   hand. The count query stays in the deploy steps for that reason.

## Independent review (2026-12-10): ten fixes

| # | Fix | Commit |
|---|---|---|
| 1 | The grants search writes nothing to the grant product. `find` is not called. `searchPrograms` uses `listOpenPrograms`, `repoFacts`, `evaluate`, `rankReady`, `rankGaps` and keeps id, name, money, closing date and gap. Test: installations, project_reports, applications (claims), builders and programs are the same rows before and after | d7df72f4 |
| 2 | The try is claimed first in one UPDATE, so parallel `day` calls run one search. The record read and the search run under a 4 second timeout and one catch: on a timeout or a failure the lane says nothing and tries again on the next date | d7df72f4 |
| 3 | `batch_tapped_at` is set by a tap that recorded a message, or by a tap on other drafts when no message waits and every Sell order of the day has its result. First-message drafts after a post-only tap are taken | 756e3a0c |
| 4 | Caps count what still waits from the carried day plus what is prepared for today. The order's room and the draft check read one count (`preparedOn`) | 756e3a0c |
| 5 | A link with `?`, `#`, or any mark outside `/ . _ ~ % -` after the host is refused; so is one `scrubSecrets` would change | 4d8b990f |
| 6 | No top-level `materials` on the `day` reply. A new link is named once in the brief; after that a link rides in `facts.links` of the Sell, Content and Grants orders that use it, and in the record read. With nobody waiting the reply is measured whole | 4d8b990f |
| 7 | One application per program per founder, across his projects. No fallback to the only project of the grant record: with no project of the same name the lane is off with its one line | d7df72f4 |
| 8 | One post and 3 comments a date per founder. The post streak counts dates in a row ending today or yesterday. A carried post is `carried.prepared`, not `carried.messages` | 756e3a0c |
| 9 | `legacyPerson` and the two-form skip lookup are removed. `a@b.com/x` and `a:/b` are refused by `person()` and left out by the SQL copy | 1203162c |
| 10 | A comment carries no person and no other field (the draft schema is strict). The tool text says it is a public reply the founder posts | 756e3a0c, 4d8b990f |

All five material kinds and comments are kept.

## Gates (run once more after the review fixes)

| Gate | Result |
|---|---|
| `tsc --noEmit` in apps/frontend | clean |
| `pnpm -s lint` | 2 errors, 2 warnings: the known ones on main (`cron.test.ts`, `owner-digest.test.ts`, `applicants.ts`). None in the brain |
| brain tests | 265 of 265 pass |
| `pnpm -s test` | 2,645 tests: 2,642 pass, 3 fail. The 3 are the known ones on main (L1g-4 in `guide.test.ts`, official-reader items 3 and 5) |
| `pnpm -s test:flags-on` | 2,645 tests: 2,642 pass, the same 3 fail |
| `next build` in apps/frontend | built; `.next` removed |

## Sizes against the budgets (characters, after the review fixes)

| Measure | Calls | v2.1 | v2.2 | Budget |
|---|---|---|---|---|
| tool_list | 1 | 5,235 | 5,213 | 5,250 |
| day | 1 | 2,775 | 3,093 | 3,500 |
| setup_day | 1 | 1,579 | 1,919 | 4,200 |
| report | 1 | 143 | 143 | 700 |
| steady_day | 3 | 3,087 | 3,407 | 5,250 in 3 calls |
| nothing_due | 1 | 137 | 136 | 525 |
| record_read | 1 | 2,390 | 2,392 | 7,000 |
| people_day | 1 | 3,435 | 3,413 | 3,500 |
| people_record | 1 | 5,212 | 5,210 | 7,000 |
| lanes_day (new: Sell 4 orders, Build, Content, Grants with 3 programs; Materials waits) | 1 | | 3,444 | 3,500 |
| lanes_day_worst (new: ten people waiting, every text at its longest) | 1 | | 3,347 | 3,500 |
| lanes_record (new: 5 materials, 25 applications, 30 days of posts on the people record) | 1 | | 6,603 | 7,000 |
| idea_to_first_payment | 10 | 8,530 | 9,110 | 28,000 in 15 calls |

A material order, a grants order of 3 programs and the content order come together in one `day` reply on a lighter
day (`room.test.ts`, first test). On a full steady day they do not fit in 3,500, so the material order waits a date.
No budget was raised.

## Lines

`git diff --shortstat origin/main...HEAD -- apps db`: 30 files changed, 2087 insertions(+), 169 deletions(-).

Deleted: `THEN_FULL` and `THEN_NO_BATCH`; the channels `x_reply` and `other`; the greedy lane sizing; `post` as an
event that is "not recorded in v2.0"; the count of every stored draft as a sales message; three argument
descriptions and two sentences of the tool text.

## Rulings taken alone (the owner may overturn each)

1. Applications are brain rows with the catalog id. `track` is not called: with the shipping flags an `applied`
   wants proof and a checked final draft, and it takes its own locks.
2. The search is for the project of the founder's grant record whose id or name is the brain project's slug or
   product name. With no such project the lane is off with one line (review item 7).
3. The search runs at most once in 7 days per project. A failed search is tried again on the next date.
4. `find` is not called (review item 1). The search skips what only `find` does: the builder's tier bar, steps
   marked done, the never list and claims of the grant tools. `repoFacts` keeps its own read cache of public code.
5. Lane cut order when usage is tight: materials, content, grants, build, start, grants closing within 7 days,
   sell. Costs are guesses: materials 1, content 0.5, grants 1 percent.
6. Room order: Materials, then Content, then Grants wait for the next date. Sell, Start and Build never do.
7. A missed post never holds Build. A tap that names only posts, comments or applications does not close a batch
   in which messages to people still wait.
8. A post nobody touched is carried one date and then dropped, like a message. A skipped post ends the streak.
9. A comment is its own kind. The channels `x_reply` and `other` are deleted.
10. A material link is at most 150 characters, https, a public host name with no port; a punycode host is refused.
11. A material is asked for by need: one_pager and website once the offer is set, deck and demo_video once a grant
    program fits, founder_video after the first real payment. One order a day; asked again after 7 days.
12. Program text kept: name 60, money 40, gap 80 characters. The record names the last 5 programs submitted to.
13. One application per program per founder, ever, when it was submitted or skipped by him. A dropped one may be
    drafted again after the next search.
14. A skipped post counts as the day's post: no second post is drafted that date.
15. Sell orders carry the one-pager link only; Content the website and the demo; Grants all five.
16. `brief.dropped.messages` still counts every dropped draft, a post included.

## Open owner items

- An application submitted through the brain is not in `track`. The founder's own grant agent may list the program
  again. Say if applications should be written to the grant tracking too, and with what proof.
- The brain's search skips the tier bar and the never list of the grant tools, so the order may name a program the
  grant tools would hide or gate. Say if those should be read (read only) too.
- A Google Docs share link ends in `?usp=sharing` and is now refused: the bot must send the plain address.
- The costs of the three lanes are guesses. One week of real usage numbers would set them.
- Whether a full steady day should drop Materials first (as built) or Content first.
- LinkedIn posts: nothing checks that the founder has a LinkedIn. Chief may draft for `x` only.
- The routine in Chief must be pasted again (`docs/earnkit-v2/chief-routine.md`).

## Deploy steps

1. Merge the PR. No new environment variable, cron, service or paid API.
2. Run the read-only production count below and note it.
3. `pnpm db:migrate` on production. It adds `brain_projects.materials`, `brain_projects.grants` and
   `brain_days.extras`, each with a default. It copies nothing new and can run twice.
4. Deploy the frontend service the usual way (`railway up`). The flag `brain` stays owner only.
5. Check: `day` with `read: "record"` on the owner's project still answers and shows `sends` as before.
6. The owner pastes the new routine and the "New in v2.2" block into Chief.

### Read-only production count (legacy people rows)

The migration copies nothing in v2.2. v2.1 stored a person with `www.`, `mobile.` or `m.` cut from emails and bare
handles too. v2.2 no longer matches that old form (review item 9), so a skip or a send stored then would not hold
for the full address. This count shows whether any such row can exist; the coordinator handles any by hand:

```sql
SELECT count(*) AS people,
       count(*) FILTER (WHERE skipped_at IS NOT NULL) AS skipped,
       count(*) FILTER (WHERE sent_at IS NOT NULL) AS sent,
       count(*) FILTER (WHERE (skipped_at IS NOT NULL OR sent_at IS NOT NULL) AND (person LIKE '%@%' OR person NOT LIKE '%/%')) AS email_or_handle_rows
FROM brain_people;
```

## Not done, not verified

- Nothing was run against production or against the real Grok bots. No push, no PR, no deploy.
- The search ran in the tests against the test catalog with no network. Its GitHub read (`repoFacts`) and how long
  it takes on production data were not measured; it has 4 seconds.
- The review's probe files were read for their sequences; the fixes are covered by tests in the repo, and the
  probes themselves were not rerun.
- No post, comment or application was ever made by a real bot. The tap is still Chief's word.
- A link is never opened, so a dead link is shown as new.
- The counts of a post a day later (likes, replies) are not built.
- The grant result is not joined back to the project.

## PR text

Title: Brain v2.2: materials, grants, content

```
Brain v2.2 adds three lanes to the founder's day, inside the two tools and v2.0's budgets.

- Content: one order a day for a post and up to 3 comments. Each is a draft in the batch. The founder posts; his
  tap records it. One post a date per founder. The brief opens with the post streak.
- Materials: five kinds, each a link a bot reports. EarnKit keeps the link and never opens it. One material order
  a day at most, only when a lane needs it. A link rides in the orders that use it.
- Grants: once in 7 days EarnKit reads the open catalog for the founder's project (read only: no find is stamped,
  nothing of the grant product is written) and orders an application for up to 3 programs. The founder submits;
  his tap records it. One application per program per founder.
- When usage is tight, Materials, Content and Grants go before Build and Sell. When the reply has no room, a new
  lane waits a date.
- Two security fixes of v2.1: paid is never an approval; a host prefix is never cut from an email or a handle.
- Ten fixes from an independent review are in the ledger.

No new tool, argument, gate, table, cron, service, env var or paid API. `find` and `track` are unchanged and not
called. Migration: three columns with defaults. Flag `brain` stays owner only.

Tests: 265 brain tests; the full suites as in the ledger. Sizes: tool list 5,213 of 5,250; worst day 3,444 of 3,500.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```
