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
| 12 | Docs, routine, gates | done | all gates | this commit |

## Security fixes of v2.1 (task 0, reported apart)

1. `people.ts`: `paid` never counts as an approval. A first message is drafted or recorded as sent only for a
   person with `approved_at` and `approved_call` set by an earlier report. Status is not read for this. Follow-up
   and reply paths were checked: they need a recorded sent message and a reported reply, not an approval. Commit
   61da7529.
2. `guards.ts` `person()`: `www.`, `mobile.` and `m.` are cut only from a URL or host form (a scheme, or a `/`
   with no `@` before it). An email local part and a bare handle keep them. The SQL copy in `schema.sql` has the
   same rule and the test that compares the two still runs. Commit 61da7529.
3. Follow-up: rows stored under v2.1's rule are still matched. `legacyPerson` gives the old form; `skippedPeople`
   returns a set that matches both forms, and the send and suggestion checks look up both. A skip matches a little
   too much, never too little. No row is rewritten. Commit daaba44e.

## Gates (run once, at the end)

| Gate | Result |
|---|---|
| `tsc --noEmit` in apps/frontend | clean |
| `pnpm -s lint` | 2 errors, 2 warnings: the known ones on main (`cron.test.ts`, `owner-digest.test.ts`, `applicants.ts`). None in the brain |
| brain tests | 258 of 258 pass |
| `pnpm -s test` | 2,638 tests: 2,635 pass, 3 fail. The 3 are the known ones on main (L1g-4 in `guide.test.ts`, official-reader items 3 and 5) |
| `pnpm -s test:flags-on` | 2,638 tests: 2,635 pass, the same 3 fail |
| `next build` in apps/frontend | built; `.next` removed |

## Sizes against the budgets (characters)

| Measure | Calls | v2.1 | v2.2 | Budget |
|---|---|---|---|---|
| tool_list | 1 | 5,235 | 5,213 | 5,250 |
| day | 1 | 2,775 | 3,117 | 3,500 |
| setup_day | 1 | 1,579 | 1,942 | 4,200 |
| report | 1 | 143 | 142 | 700 |
| steady_day | 3 | 3,087 | 3,431 | 5,250 in 3 calls |
| nothing_due | 1 | 137 | 137 | 525 |
| record_read | 1 | 2,390 | 2,390 | 7,000 |
| people_day | 1 | 3,435 | 3,413 | 3,500 |
| people_record | 1 | 5,212 | 5,212 | 7,000 |
| lanes_day (new: Sell 4 orders, Build, Content, Grants with 3 programs; Materials waits) | 1 | | 3,401 | 3,500 |
| lanes_day_worst (new: ten people waiting, every text at its longest) | 1 | | 3,354 | 3,500 |
| lanes_record (new: 5 materials, 25 applications, 30 days of posts on the people record) | 1 | | 6,603 | 7,000 |
| idea_to_first_payment | 10 | 8,530 | 9,158 | 28,000 in 15 calls |

A material order, a grants order of 3 programs and the content order come together in one `day` reply on a lighter
day (`room.test.ts`, first test). On a full steady day they do not fit in 3,500, so the material order waits a date.
No budget was raised.

## Lines

`git diff --shortstat origin/main...HEAD -- apps db`: 30 files changed, 1841 insertions(+), 172 deletions(-). Code (with `samples.ts`): about 810 added, 129
removed. Tests: about 1,030 added, 43 removed.

Deleted: `THEN_FULL` and `THEN_NO_BATCH`; the channels `x_reply` and `other`; the greedy lane sizing; `post` as an
event that is "not recorded in v2.0"; the count of every stored draft as a sales message; three argument
descriptions and two sentences of the tool text.

## Rulings taken alone (the owner may overturn each)

1. Applications are brain rows with the catalog id. `track` is not called: with the shipping flags an `applied`
   wants proof and a checked final draft, and it takes its own locks.
2. The search is for the project of the founder's grant record whose id or name is the brain project's slug or
   product name, else the only project there. Several with no match: the lane is off with one line.
3. The search runs at most once in 7 days per project. A failed search is tried again on the next date.
4. `find` is called as it is, so it stamps the installation as any find does (last find time, last gaps, the saved
   report, stale claims released). Nothing of `find` was changed.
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
13. One application per program, ever, when it was submitted or skipped by the founder. A dropped one may be
    drafted again after the next search.

## Open owner items

- An application submitted through the brain is not in `track`. The founder's own grant agent may list the program
  again. Say if applications should be written to the grant tracking too, and with what proof.
- The weekly search stamps the grant installation as a find. Say if the brain's search should leave no trace there.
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

The migration copies nothing in v2.2. This count shows whether any row stored under v2.1's person rule exists, so
the coordinator can see whether the legacy match matters:

```sql
SELECT count(*) AS people,
       count(*) FILTER (WHERE skipped_at IS NOT NULL) AS skipped,
       count(*) FILTER (WHERE sent_at IS NOT NULL) AS sent,
       count(*) FILTER (WHERE (skipped_at IS NOT NULL OR sent_at IS NOT NULL) AND (person LIKE '%@%' OR person NOT LIKE '%/%')) AS email_or_handle_rows
FROM brain_people;
```

## Not done, not verified

- Nothing was run against production or against the real Grok bots. No push, no PR, no deploy.
- The real `find` was run in process once in the tests against the test catalog with no network. Its GitHub and
  evidence reads, and how long it takes on production data, were not measured.
- No post, comment or application was ever made by a real bot. The tap is still Chief's word.
- A link is never opened, so a dead link is shown as new.
- The counts of a post a day later (likes, replies) are not built.
- The grant result is not joined back to the project.

## PR text

Title: Brain v2.2: materials, grants, content

```
Brain v2.2 adds three lanes to the founder's day, inside the two tools and v2.0's budgets.

- Content: one order a day for a post and up to 3 comments. Each is a draft in the batch. The founder posts; his
  tap records it. The brief opens with the post streak.
- Materials: five kinds, each a link a bot reports. EarnKit keeps the link and never opens it. One material order
  a day at most, only when a lane needs it.
- Grants: EarnKit runs its own search once in 7 days and orders an application for up to 3 open programs. The
  founder submits; his tap records it.
- When usage is tight, Materials, Content and Grants go before Build and Sell. When the reply has no room, a new
  lane waits a date.
- Two security fixes of v2.1: paid is never an approval; a host prefix is never cut from an email or a handle.

No new tool, argument, gate, table, cron, service, env var or paid API. `find` and `track` are unchanged.
Migration: three columns with defaults. Flag `brain` stays owner only.

Tests: 258 brain tests; the full suites as in the ledger. Sizes: tool list 5,213 of 5,250; worst day 3,413 of 3,500.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```
