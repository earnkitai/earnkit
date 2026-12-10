# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v2-1-plan.md

Design: `brain-v2-design.md`. Branch `brain-v2-1` from origin/main (Brain v2.0 live). One PR. Flag `brain` stays
owner only. Every dispatch carries `DATABASE_URL=postgresql://localhost:5432/earnkit_test`. Tests first.

## Tasks

| # | Task | Status | Tests | Commit |
|---|---|---|---|---|
| 0 | Plan and ledger | done | | this commit |
| 1 | Settings follow the founder; routine time and brief time named apart | done | projects, calendar, read | aaa3b630 |
| 2 | Schema: `brain_people`, `people_off`, the copy | done | schema, builders | 9c73c727 |
| 3 | Suggestions, `sell-people`, `source_unreadable` | done | people | 90c32343 |
| 4 | The `people` tap; `list_mark` deleted | done | people, guards | c55d91af |
| 5 | Drafts for approved people only | done | people | 7c7e35e2 |
| 6 | `person_status`: replied, call, paid | done | people | 2188d71d |
| 7 | `brief.people` and the record read | done | people, read | 183dc927 |
| 8 | Tool text, samples, budgets, journey | done | budget, journey, mcp, carry, report, streak | 7966da63 |
| 9 | The yes-family self-check | done | people (last test) | 7966da63 |
| 10 | Docs, the Chief routine, the gates | done | | 9a082829 |
| 12 | Independent review: D1, D2, F1 to F9 | done | guards, people, schema, report, streak, journey | this commit |
| 11 | Coordinator's two changes: replies only to people already messaged (`inbound` suggestions); a first draft waits with a suggested person, one answer in two reports | done | people, report, journey, orders | this commit |

Tasks 3 to 7 each passed their own tests. The v2.0 expectations that the new orders changed (report, journey, carry,
streak, mcp) were updated in task 8, so the commits of tasks 3 to 7 are not green on their own. The branch head is.

## Gates (2026-12-10, at the head)

| Gate | Result |
|---|---|
| `tsc --noEmit -p apps/frontend` | clean |
| `pnpm -s lint` | 2 errors, 2 warnings, all in cron.test.ts, owner-digest.test.ts, applicants.ts (as on main) |
| `pnpm -s test` | 2,608 tests, 2,605 pass, 3 fail (L1g-4, official-reader items 3 and 5: as on main) |
| `pnpm -s test:flags-on` | 2,608 tests, 2,605 pass, the same 3 fail |
| `next build` | passes; `.next` removed |

Brain tests alone: 228, all pass. Run again after task 12 (the review).

## Sizes against budgets

| Sample | Characters | Budget |
|---|---|---|
| Tool list | 5,235 | 5,250 |
| `day`, steady | 2,487 | 3,500 |
| `day` with suggested people (15 waiting, 1 inbound and 6 warm shown) | 3,433 | 3,500 |
| Setup day | 1,258 | 4,200 |
| `report` reply | 143 | 700 |
| Steady day, 3 calls | 2,797 | 5,250 |
| Nothing due | 136 | 525 |
| Record read | 2,392 | 7,000 |
| Record read, worst case (75 active people, long values; 42 named, 33 counted) | 5,210 | 7,000 |
| Idea to first payment, 10 calls, three dates | 8,015 | 28,000 (15 calls) |

The tool list has 15 characters left. The next argument needs a cut elsewhere.

## Lines

`git diff --shortstat origin/main...HEAD -- apps db`: 29 files, 1,800 added, 243 removed, most of the added lines in
`people.test.ts` and `people.ts`.

Deleted: the `list_mark` event (its case in `prepare`, `MARKS`, `SKIP_IS_FINAL`, the go mark and its check), the
skip read over `brain_events`, the "find people" facts of `sell-first` (`max`, the customer line when the people
order carries it), the follow-up read over send events. The properties of the `list_mark` tests are kept on the
people tap: a skip is final, across the founder's projects, under every form of the address.

## Rulings taken alone

1. One row is one address on one channel. The same human on X and on LinkedIn is two rows.
2. (Coordinator, task 11.) Suggested on day D; shown, drafted, approved and sent on D+1. Mine within it:
   `sell-first` is issued whenever suggested people wait, and the draft is made on D+1 for the people the brief
   shows, so it is in D+1's batch. A draft made on D in the report that suggests the person is taken only if D issued
   `sell-first`, and then rides the carry-over into D+1 (which holds Build for that day, as any carried batch does).
   A draft for a suggested person leaves the status at suggested until the approval; then it is drafted.
3. 20 suggestions a day at most; the order stops at 50 unanswered. A report takes 20 people.
4. `why` is 90 characters, one line, scrubbed.
5. (Removed in the review, D1.) People are approved by name only.
6. (Coordinator, task 11.) A reply is only for a person who was sent a message. A person who wrote in is suggested
   with source `inbound`, taken on any day with a Sell order, inside the same 20 a day and 50 unanswered.
7. Status never moves back. A drafted person whose draft was skipped or dropped is listed for a draft again.
8. replied and call need a person who was sent a message. They are claims and sit under `reported`.
9. paid: Growth names the person and the Stripe id; the payment row must be verified, live, of this project, not
   reversed and matched to no one. A buyer who is not on the list is added as paid. A payment later reversed stops
   counting in `paid`. Who paid is a claim; the amount is checked.
10. A source that cannot be read is cleared by the operator: `UPDATE brain_projects SET people_off = '{}'`.
11. The brief shows as many suggested people as the day's 3,500 characters leave room for, 10 at most, 1 at least.
12. A new project takes its four settings from the founder's latest project by id, a killed one included.
13. The people tap is not listed under `gates` in the record read. It is no gate that is passed once.
14. The copy of old rows is SQL. It follows `person()` for the common forms (scheme, `www.`, query, fragment,
    trailing slash, x.com and twitter.com, `Name <email>`), not for every odd one.

15. (Task 11.) At most 10 first drafts wait for suggested people (`SUGGESTED_DRAFTS_MAX`), and all first drafts
    stay inside the 15 of a batch.
16. (Task 11.) A skip drops every waiting draft for the person in all of the founder's projects (state failed,
    `person_skipped`). When that leaves the day's batch with no draft, the batch is closed, so Build is not held.
17. (Task 11.) The brief shows a suggested person whose draft waits before one with none, then inbound, warm, cold.
18. (Task 11.) A batch tap that only names keys it refuses still closes the batch, as in v2.0. Chief must send the
    people tap and the batch tap in two reports; the refused keys can be sent in a later batch tap that day.
19. (Task 11.) A live draft is one of the project's two latest days. An older draft left untouched no longer keeps
    its person off the order.

## Review (independent, 2026-12-10): no blocker; what was applied

| Item | What changed |
|---|---|
| D1 | `approved` on the people tap is names only. `"all"` is refused as bad input. |
| D2 | `countsAsFirst`, the `counts_as_first` stamp, its read in the 24 hour count and `sentBefore` are deleted. Only a first message counts toward the 25. |
| F1 | `person()`: NFKC, invisible and bidi characters out, lowercase, `m.` stripped like `www.` and `mobile.`, `//` collapsed, trailing `.` `,` `/` cut, an X or Twitter address is its first path segment, a value with a character outside `a-z 0-9 . _ @ / : + ~ -` is refused, as are nitter.net, fxtwitter.com and vxtwitter.com, reserved X paths, a bare x.com, an email at x.com or twitter.com, and more than 60 characters. Every variant of the probe is `ada` or refused, except `instagram.com/ada`, which is another address (ruling 1). |
| F2 | A reply needs `replied_at` from a `person_status: replied` of an earlier report (`replied_call`), one waiting reply per person, and at most 3 replies recorded as sent to one person in 24 hours, checked at the draft and at the tap. |
| F3 | A source mark counts for 7 days from the date the brief named it; one mark in a report; the record read shows `cannot_read` while a mark counts. |
| F4 | The record's named people are cut at 2,500 characters of values as well as at 60. The record sample is now the worst case (75 active people, 50 of them under 60-character values). The day sample has an inbound person. |
| F5 | The why line loses zero-width, soft-hyphen and bidi characters. `known` is an enum, so it holds no free text. |
| F6 | The copy reads an old value the way `person()` does (a test compares the two on the probe's values), trims every kind of whitespace, keeps a skip beside a send with a long channel (the channel is left empty), and counts a v2.0 reply stamped `counts_as_first` as a sent first message. A mirror host of X is read as the handle, so a skip matches more. Still `ON CONFLICT DO NOTHING`. |
| F7 | `sell-first` advertises `max` as what will be taken: the approved people listed plus the suggested people who can still get a draft (10 less the drafts already waiting), inside the batch room. With 10 waiting and nobody approved the order is not issued. The Build hold applies only while a batch is carried into the day; the day its drafts are dropped the hold ends. |
| F8 | `person_status` is refused for a skipped person. A payment that stops counting lets go of its person: the row returns to the status its recorded facts give and can take a later payment. A batch tap whose every key is refused does not close the batch. |
| F9 | Tap-time skip refusal is tested in report.test.ts ("a skip mark and the 25 in 24 hours cap refuse a send whatever the tap says"). A non-first kind against its cap: the reply cap, in guards.test.ts and people.test.ts. |

Rulings of mine inside the review items:

- F7: "subtract the waiting drafts from the room" is done on the cap of 10, not on the batch room: carried drafts are
  already taken out of the batch room, so taking them out twice would under-ask.
- F1: 60 characters also applies to stored rows (the table's CHECK). An older stored value that no longer reads as
  a person matches nothing and cannot be reported again.
- F3: a mark that no `day` reply has named yet does not age.
- F2: the reply cap counts replies of the project, on the time the brain stamped.
- F8: a buyer added to the list only by `paid` returns to an inert row (no source) when the payment is reversed.

Not done from the review: nothing skipped. The probes in the review folder were not re-run as a whole; their cases
are in the test files.

## Open owner items

1. Is one day between a suggestion and the founder's answer right, or should Chief show suggestions the same day?
2. An unanswered suggested person keeps a draft for a day, then it is dropped and Growth drafts again. Fine?
3. 20 a day and 50 unanswered: the right numbers?
4. A skip cannot be undone by a tool. The operator can clear it in the database (`skipped_at`). Should a tap of
   the founder undo it?
5. `paid` names the person by the bot's word while the amount is Stripe-checked. A match of the Stripe buyer email
   with the person would make it a check, later.
6. The operator clears an unreadable source by hand. Should a tap of the founder clear it?
7. Paste the new routine and the "told once" block from `docs/earnkit-v2/chief-routine.md` into Chief.

## Deploy steps

1. Merge the PR. No new environment variable, cron, service or paid API.
2. Run the read-only production check below and read its "left out" rows.
3. `pnpm db:migrate` on production. It adds `brain_people` and `brain_projects.people_off`, and copies the old skip
   marks and sent first messages into the list. It can run twice.
4. Deploy the frontend service the usual way (`railway up`). The flag `brain` stays owner only.
5. Check: `day` with `read: "record"` on the owner's project shows `people` with the sent count of the old sends,
   and `settings` with `routine_at` and `founder_reads_brief_at`.
6. The owner pastes the routine into Chief. The ideal customer is set by `offer_set` with `customer`; until it is
   set the people order is not issued.

## Production check before the migrate (read only)

Run on production before `pnpm db:migrate`. It needs no v2.1 table. It counts the old skip events and done first
sends, the people rows the copy will make from them, and lists every old value the copy leaves out and every pair
of old values that become one person.

```sql
WITH raw AS (
  SELECT e.project_id, e.type, e.payload->>'recipient' AS recipient,
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      lower(regexp_replace(regexp_replace(regexp_replace(
        regexp_replace(normalize(e.payload->>'recipient', NFKC), '[­͏؜᠎​-‏‪-‮⁠-⁩﻿]', '', 'g'),
        '^\s+|\s+$', '', 'g'), '^.*<([^<>]+)>$', '\1'), '^\s+|\s+$', '', 'g')),
      '^(mailto:)?([a-z][a-z0-9+.-]*:/+)?((www|mobile|m)\.)?', ''), '[?#].*$', ''), '/{2,}', '/', 'g'), '[.,/]+$', ''),
      '^(x\.com|twitter\.com|nitter\.net|fxtwitter\.com|vxtwitter\.com)(/@*([^/]*).*)?$', '\3'), '^@+', ''), '[.,]+$', '') AS person
  FROM brain_events e
  WHERE e.source = 'trusted' AND e.payload->>'recipient' IS NOT NULL
    AND ((e.type = 'list_mark' AND e.payload->>'mark' = 'skip')
      OR (e.type = 'send' AND e.state = 'done' AND (COALESCE(e.payload->>'kind', 'first') = 'first' OR e.payload->'counts_as_first' = 'true'::jsonb)))
), judged AS (
  SELECT *, (person ~ '^[a-z0-9._@/:+~-]+$' AND length(person) <= 60) AS kept FROM raw
)
SELECT 'old skip events' AS what, count(*) FILTER (WHERE type = 'list_mark')::text AS value FROM judged
UNION ALL SELECT 'old done first sends', count(*) FILTER (WHERE type = 'send')::text FROM judged
UNION ALL SELECT 'people rows the copy makes', count(DISTINCT (project_id, person)) FILTER (WHERE kept)::text FROM judged
UNION ALL SELECT 'of them skipped', count(DISTINCT (project_id, person)) FILTER (WHERE kept AND type = 'list_mark')::text FROM judged
UNION ALL SELECT 'of them sent', count(DISTINCT (project_id, person)) FILTER (WHERE kept AND type = 'send')::text FROM judged
UNION ALL SELECT 'left out: ' || type, project_id || ' ' || quote_literal(recipient) FROM judged WHERE NOT kept
UNION ALL SELECT 'two old values, one person: ' || person, project_id || ' ' || string_agg(DISTINCT quote_literal(recipient), ', ') FROM judged WHERE kept GROUP BY project_id, person HAVING count(DISTINCT recipient) > 1;
```

After the migrate, `SELECT count(*) FILTER (WHERE skipped_at IS NOT NULL), count(*) FILTER (WHERE sent_at IS NOT NULL) FROM brain_people`
gives the same two numbers as "of them skipped" and "of them sent".

## Not verified

- No run against production data: the copy statement ran on the test database and the v1 fixtures only.
- No live Stripe call. Fixtures only.
- Drafts that are waiting in production when this deploys and whose person is not on the list are refused at the
  batch tap (first messages) and are dropped a day later. The owner's project is the only one.
- Chief was not run against the new tools. The tool text is measured, not tried on Grok.
- Whether Growth can read X followers, LinkedIn connections and email contacts at all is outside the code.

## PR text

Title: Brain v2.1: people

EarnKit keeps the founder's people list. Growth suggests people who fit the ideal customer; the founder says yes or
skip in Chief's chat; first messages go only to approved people.

- One new table, `brain_people`, one row per project per person. The skip marks of v2.0 are rows of it and
  `list_mark` is deleted.
- New order `sell-people`: up to 20 suggestions a day from X, LinkedIn and email, paused at 50 unanswered. A source
  that cannot be read is reported once, named in the brief once and left out until the operator clears it.
- `report` takes `people`, the tap `people` (approved, skipped) and the events `person_status` and
  `source_unreadable`.
- `day` shows suggested people, warm first, at most ten, inside the 3,500 characters. The record read has the list.
- A first draft may wait with a suggested person: the founder approves by name and sends in one answer, reported
  as the people tap and then the batch tap. A follow-up goes only to a person already messaged, a reply only to a
  person reported as replied in an earlier report. A person who wrote in is suggested as `inbound`. A skip drops
  the waiting draft.
- A person is compared in a strict form: a look-alike of a skipped person is that person or is refused.
- Status moves forward only. Sent comes from the batch tap, only for a person approved in an earlier report. Replied and call are shown as reported. Paid needs a
  verified payment of the project, one person per payment.
- A new project takes the founder's time zone, brief time, usage share and reset day from his latest project. The
  record names the routine time and the brief time apart.
- Migration is additive and can run twice. No new environment variable, cron or service.
- Tests: 2,608, the same 3 failing as on main. Lint as on main. Sizes are in the ledger.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
