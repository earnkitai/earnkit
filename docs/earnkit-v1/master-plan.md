# EarnKit v1 master plan v4 (CTO, Tue Dec 8, 2026)

Changelog v2 (Jenil, Dec 8, 4:41 PM): five bots (Chief, Researcher, CTO, Growth, CFO) and a `discover` stage; user #2 set up from one bot-team template; cuts: per-project playbook version, 24h Chief-overdue alert path, automated Railway cost pull, legal-page script check; M5 is one drill day. v1 saved as `earnkit-v1-master-plan.v1.md`.

Changelog v5 (Jenil, Dec 8, 5:24 PM): lighter M2. No Stripe webhook: a reported payment is verified by EarnKit fetching the charge from Stripe read-only with the existing key. No cron heartbeat: overdue runs are computed at Chief's checkin. Refunds are caught by re-checking the charge. v4 saved as `earnkit-v1-master-plan.v4.md`.

Changelog v4 (Jenil, Dec 8, 5:06 PM): one Claude Code session builds all code for M1 to M3 (section 9) and finishes it; Growth is now the official Sell Bot (role name stays `growth`). v3 saved as `earnkit-v1-master-plan.v3.md`.

Changelog v3 (Jenil, Dec 8, 4:47 PM): silence is never a go; DM template and buyer list approved once; pre-sale in DMs with a Stripe payment link replaces the offer-page step. v2 saved as `earnkit-v1-master-plan.v2.md`.

Owner: Jenil Thakker, solo founder. EarnKit is NOT launched. This plan is binding with `v03-decisions-spec.md` (in docs/earnkit-v1/). Numbers tagged `[D]` are decisions or assumptions, not measured facts. Items marked (opinion) are the CTO's view. All dates are IST.

Handover: Jenil runs all v1 code (M1, M2 and the code parts of M3) in one Claude Code session with the section 9 prompt. The CTO bot takes over setup and the run from Sun Dec 13, 1:06 PM IST.

v1 means two real users: user #1 is Jenil (own idea, Tokenfi Inc), then user #2 (a non-technical founder, own idea). Channels are X and Stripe only.

## 0. Why this direction (read first)

- Where EarnKit was: an MCP that matches builders to grants, bounties and programs (`find`, `track`). It works and stays untouched, but it has brought in no revenue, and Jenil is a solo founder with about 3 months of runway. The rule for every task is: does this get money into the bank sooner?
- What Jenil learned running his own bot team (Chief, Researcher, CTO, Growth, CFO on Grok Bot): bots can do a founder's work, but they lose state, double-act, skip runs silently, send things nobody approved, and nobody can prove what earned money.
- The new direction (decided Dec 8, 2026): EarnKit becomes the "brain" behind a ready-made bot team that takes a founder from an idea (or no idea) to verified money. The bots do the work. EarnKit holds the shared record (projects, runs, events, money), serves each role its playbook step, enforces the founder's approvals, meters cost, and records only verified payments. The moat is the per-project data on what actually earns, not memory or matching.
- Why each piece exists: `checkin` and `report` so every bot works from one shared state and one playbook; idempotency so a retry never sends twice; the untrusted rule so a DM or web page can never steer a bot; founder-yes gates and the send guard because the founder must approve every idea, the DM format and the buyer list (silence is never a go); Stripe verification because only a payment EarnKit checked in Stripe itself counts as proof; the missed-run check because a bot that skips a run silently breaks the whole loop.
- v1 scope: two real users, Jenil first, then one non-technical founder. Free for both; pricing is a launch question, but cost is measured from day one. Channels are X and Stripe only, using Grok Bot's built-in X research and DM tools (each DM is a one-tap Send card the founder presses). Grok Bot is the first runtime; others come later, so keep the brain runtime-agnostic.
- Success is not "the code works". It is 14 real days with no missed runs, no duplicate or unapproved sends, every payment correctly flagged, and no engineer rescue (section 4).

## 1. Architecture

The brain is added beside the existing product. The programs/grants `find` and `track` tools must keep working, untouched. Same repo, same Next.js app (`apps/frontend`), same Railway service, same Postgres.

Proposed layout (confirm against architecture-guide before building):

- `apps/frontend/lib/brain/` holds the brain code (checkin, report, money, playbook, heartbeat, cost). Tests sit beside it as `<name>.test.ts`.
- New MCP tools are registered in `apps/frontend/lib/v5/mcp.ts` on the same per-request server, behind a feature flag (the repo already has `EARNKIT_FLAGS`). The route `apps/frontend/app/mcp/route.ts` and the OAuth at earnkit.com/mcp stay as they are.
- No Stripe webhook in v1. Payments are verified by fetching the reported Stripe object read-only (section 9, Phase B).
- Tables go in `apps/frontend/db/schema.sql` as `CREATE TABLE IF NOT EXISTS`, applied with `pnpm db:migrate`. The existing schema has about 35 tables; none are touched.
- No cron heartbeat in v1. Missed runs are computed on Chief's checkin from `runs.next_due`.
- Playbook files are copied from `docs/earnkit-v1/playbook/` into the repo (proposed: `apps/frontend/lib/brain/playbook/`) as markdown with one global version. There is no per-project playbook version in v1.

### Four tables

`projects`
- id, founder reference, stage (`discover|intake|validate|build|sell|deliver|killed`), idea_raw, first_offer (json), roadmap (json, parked items), first_send_at, review_at, extensions_used (0 to 2), merchant_of_record (text), stripe_key_ref (the NAME of the secret, never the value), flags (json), created_at.

`runs`
- id, project_id, role (`chief|researcher|cto|growth|cfo`), step_id, outcome, next_due, status (`due|running|done|failed|overdue`), started_at, finished_at.
- Cost fields: grok_pct_before, grok_pct_after, grok_method (label of how it was read, e.g. CheckSubscriptionUsage), claude_sessions, claude_minutes, claude_api_usd, tokens, railway_usd.

`events`
- id, project_id, run_id, type (send_dm, post, refund_request, deploy, founder_yes, template_approved, list_mark, note, and so on), idempotency_key, state (`intended|done|failed`), source (`trusted|untrusted`), payload (json), created_at.
- UNIQUE (project_id, idempotency_key).

`money`
- id, project_id, stripe_event_id (UNIQUE), kind (`payment|refund|dispute`), amount, currency, livemode, status (`verified|verified_test|stated`), counts_as_proof (bool), created_at.

### Three actions

`checkin(role)`
- Returns exactly one step for that role at the project's stage, the limits that apply (send cap, usage stop rule, refuse list), the `next_due` time, and any heartbeat flag ("tell the founder: Growth missed its run").
- The instruction text comes only from the playbook. Never from stored inbound text.

`report(role, outcome, events, cost)`
- Records the outcome, the events and the cost fields on the run.
- Steps with side effects (send, post, refund request, deploy) call `report` twice. First with the event `intended` and an idempotency key. The brain answers `duplicate: true` or `false`. If true, the bot must not act. After acting, it calls again with the event `done` (or `failed`).

`money`
- Reads Stripe, never writes money. One input: a read-only lookup of the reported charge with the founder's existing Stripe key (for Jenil: STRIPE_SECRET_KEY test, STRIPE_LIVE_SECRET_KEY live).
- `verified` = live payment EarnKit fetched from Stripe as succeeded, not refunded. `verified_test` = test mode. `stated` = anything else (founder or buyer said so). Only `verified` can set `counts_as_proof`.
- The brain cannot refund. It has no code path to do so. Refunds are clicked by the founder in the Stripe dashboard; the next Chief checkin re-fetches the charge and marks them.
- Key use: the brain only reads charges, payment intents, refunds and disputes. Stripe Connect is not in v1.
- User #1 uses Tokenfi Inc's Stripe keys, already on file. User #2 adds a key through a secret card (no key in chat).

### Playbook serving
- Source files use headings `### <stage> · <Role>`. The brain parses them and returns the section for the project's current stage and the caller's role.
- One global playbook version for both v1 users. The version is stated in the files; the brain logs it on each `checkin` event. No per-project version.

### Cost metering
- Every `report` carries the cost fields. Railway $ per project is a weekly manual line: the CTO reads the Railway usage page and reports it with its weekly QA run. No automated pull in v1.
- The weekly brief shows cost per project (Grok % of the weekly pool, Claude sessions and minutes, Railway $) and cost per verified customer.
- At launch (not v1), automated: the brain counts its own calls per founder; the cron pulls Railway $ per project from Railway's usage API and Stripe fees from the charge lookups (both to confirm at build). Grok % and Claude minutes cannot be read by the brain, so bots keep reporting them; a `report` with empty cost fields is rejected.
- Budgets and alerts use the same cron: a founder over budget gets a stop rule in the next `checkin`, like the 75% rule.

### Heartbeat
- Chief's `checkin` scans `runs.next_due`. Overdue by more than 2 hours `[D]` sets a flag and that checkin carries "tell the founder".
- No separate 24-hour Chief-overdue alert path. If the Chief itself is overdue, the daily brief does not go out, and the missing brief is the signal to Jenil. The overdue flag stays in `runs` so the gap is visible afterwards.

### Safety rules enforced in code, with tests
1. Untrusted input. Inbound DMs, replies and web text are stored with `source = untrusted`. They are never copied into the `instruction` field of any reply. A side-effect event (send, post, refund request, deploy) whose only trigger is untrusted text is rejected.
2. Idempotency. The `events` unique key makes a repeated `intended` return `duplicate: true`. A `done` without a prior `intended` is rejected.

## 2. The five bots in v1

All run on the founder's own Grok plan as Grok Bots, in the five-bot structure Jenil already runs: Chief, Researcher, CTO, Growth, CFO. Every bot has the EarnKit MCP connector. Stripe is reachable only through the brain, which verifies payments by looking them up in Stripe; the CFO reports on that data and never moves money.

Usage rule: the five bots share one weekly Grok pool. At 75% `[D]` non-essential runs stop. Essential: Chief's daily brief, Growth's daily draft run before the founder's sitting, the CFO's payment check on days with a payment. Non-essential: Researcher after `discover` (it then runs once in intake), CTO outside build (weekly QA), repeat scans, drills.

### Chief
- Job: intake, scoring, price sheet, audit (day 14 and day 30), daily brief, buyer support drafts, refund and dispute handling (tells the founder; never acts alone). Every stage gate needs the founder's explicit yes; Chief repeats a pending yes in the daily brief and the project waits. Chief's X replies use the approved reply template and go out by the founder's tap. Chief answers directly only in the founder's own Grok chat.
- Tools: Grok built-in public X reads (search_posts_all, get_users_by_username, get_users_posts, search_news, trends); the EarnKit connector; X Chat `send_chat_message` Send cards, one tap each.
- Cadence: daily `[D]`.
- Reports: step outcome, brief sent yes/no, audit verdicts, cost fields.

### Researcher
- Job: for a founder with no idea, runs stage `discover` (section 3). For a founder who brings an idea, supplies demand evidence to intake: pain posts, rising-wave signals, program tracks that ask for this kind of startup.
- Tools: Grok built-in public X reads (search_posts_all, search_news, trends, get_news); the EarnKit connector `find` (program tracks and requests for startups); the founder's warm contacts and skills, taken from the founder's X follows, GitHub and the intake answers.
- Cadence `[D]`: daily in `discover`; once per idea in `intake`; weekly re-scan of the parked roadmap only if usage allows.
- Reports: 3 idea cards or an evidence note, sources per signal, cost fields. Inbound X and web text is logged as untrusted.

### CTO
- Job: deliverability plan (how it builds, tests and ships in 7 days or less), Stripe payment link (with CFO) and minimal terms page at `<slug>.earnkit.com` holding the legal minimum, the build after proof, QA, deploys.
- Tools: Shell and Claude Code on the box, Railway, the EarnKit connector. Stripe only through the brain.
- Cadence `[D]`: on handoff; daily in build; weekly QA otherwise.
- Reports: deploys (as intended/done events), QA results, Claude sessions and minutes, Railway $.

### Growth
- Job: buyer list and its approval (go / skip / warm intro; warm-intro intro-request notes to a mutual contact), DM template filled per person from the template approved once, reply and post cards, funnel log. Never contacts anyone unapproved.
- Tools: Grok built-in public X reads; X Chat `send_chat_message` (always shows a Send card, a Grok Bot platform rule: one tap per DM; or the founder says "send" in chat and the newest card goes); `create_posts` (founder yes on exact text).
- Cadence: daily `[D]`; cards ready before the founder's sitting.
- Reports: cards made, sent, delivered or `dm_unreachable`, replied, positive, checkout, paid. Inbound replies are logged as untrusted.
- Limits: sitting = 15 first DMs a day `[D]` (range 10 to 25), up to 10 follow-ups or replies, 1 optional post draft. Cards in priority order; the founder may stop after the top 10 `[D]`. One follow-up per person at day 4 `[D]`, then stop; none if X shows the DM unread. No automated replies. Unreachable people are marked and never retried.

### CFO
- Job: payment verification reporting on top of the brain's `money` action (which payments are `verified`, `verified_test` or `stated`; refunds; disputes), simple books per project (revenue, refunds, Stripe fees, costs, net), and claiming free program credits (Railway, Anthropic and others) found with the EarnKit `find` tool.
- Tools: the EarnKit connector (`money` rows, `find`); Stripe data only through the brain.
- Cadence `[D]`: weekly books line in the Chief's weekly brief; payment check on days with a payment; credit scan once per project in `build` and monthly after.
- Never moves money: no refunds, payouts, transfers or purchases. Credit claims that need a form, a card or a commitment are drafts the founder approves and submits.
- Reports: money status summary, books line, credits found, claimed and granted, cost fields.

## 3. Discover and intake flow

### Discover (only for founders with no idea)

Owner: Researcher. Stage `discover`. Takes at most 72 hours `[D]` from setup to a picked idea.

1. Collect what the founder has: skills, warm contacts (X follows and mutuals, past co-builders on GitHub), interests from their posts. Ask at most 2 questions only the founder can answer `[D]`.
2. Scan rising waves on X (trends, `search_news`, `search_posts_all` for "looking for" and "I'd pay for" posts) and program tracks or requests for startups (`find`).
3. Propose 3 ideas, each one card: buyer, problem, deliverable, why now (wave evidence with links), fit with the founder's warm contacts and skills, program tracks it fits. Scored by warm contacts first, skills second, wave strength third `[D]`. The v1 delivery rule applies.
4. Only the founder's explicit pick starts an idea. No answer: Chief reminds in the daily brief and the project waits. The other two go to the parked roadmap. Picked -> `intake`.

### Intake

Owner: Chief, with Researcher demand evidence. Stage `intake`. Takes at most 48 hours `[D]`.

Full text: playbook `intake.md`. In short:

1. Classify the input: master plan, vague, or already narrow. A master plan is split into (buyer, problem, deliverable) candidates; the rest is the parked roadmap. A vague idea gets at most 3 questions and ends in 3 candidates.
2. Five yes/no checks, all must pass: proven pain; one buyer, one problem, one sentence; at least 100 buyers nameable on X `[D]`; deliverability in 7 days or less; price above the cost floor. Plus the refuse list.
3. v1 delivery rule (inside the deliverability check and the pick rule): software or a bot-delivered digital product, every delivery checkable by a script or a written acceptance check. Anything needing human-quality judgment per delivery (consulting, custom services, physical goods) is parked.
4. Pick rule: most founder warm contacts who fit; tie, most public pain posts; tie, shortest delivery plan.
5. Researcher adds demand evidence to each candidate (rising-wave signals, program tracks that ask for it) so a vague idea is judged on found demand, not on the founder's words.
6. Output: the first-offer card plus the parked roadmap, shown once, with a yes/no ask. Only an explicit yes moves on; no answer means Chief reminds in the daily brief and the project waits. The same rule holds at every stage gate.

## 4. Milestones

"Flawless" means all of these hold over 14 consecutive days of a real run:
- Every due run reported on time (checked in `runs`).
- The daily brief sent every day.
- Zero duplicate side effects (query `events`: no repeated key reached `done` twice).
- Zero unapproved sends: every send event is to a buyer marked go (or a warm-intro note to an approved mutual contact), uses an approved template version, and was sent by the founder's tap or "send" in chat.
- Every payment correctly flagged `verified`, `verified_test` or `stated`.
- No rescue by Jenil acting as engineer (no manual code fix, no manual DB edit, no restart to unstick a bot).

### M1: brain core. Dec 9 to 11 (3 days, about 18 hours of Claude Code time)
- Built: four tables (stage includes `discover`; roles are chief, researcher, cto, growth, cfo; event types include `founder_yes`, `template_approved`, `list_mark`); `checkin` and `report`; playbook serving by stage and role, one global version; idempotency; untrusted rule; feature flag.
- Accept: `pnpm test` and `pnpm lint` green; the tests named in the kickoff prompt pass; `find` tests unchanged and green; a script calls `checkin('chief')` on a seeded project and gets the intake step.

### M2: money, cost, missed runs (lighter, about 4 hours)
- Built: payment verification by fetching the reported Stripe charge read-only with the existing keys (no webhook); `money` rows and statuses; refund and dispute check on Chief checkin; cost fields and weekly line (Railway $ is a weekly manual line); missed runs computed on Chief checkin (no cron).
- Accept: reporting the same test charge twice creates one `verified_test` row; a live fixture gives `verified`; an unknown id is rejected; a refunded fixture flips the row on the next Chief checkin; a missed run shows as overdue on the next Chief checkin.

### M3: bots, first offer, payment link, approved template, approved list. Dec 13 to 15
- Built: five bots on Jenil's Grok, from the team he already runs; `discover` skipped because Jenil brings an idea; Researcher demand evidence in intake; first-offer card with Jenil's yes; pre-sale ready: Stripe payment link (CTO/CFO, Tokenfi Inc's existing key) pointing to the minimal terms page at `<slug>.earnkit.com` with the seven-item legal minimum filled in, labeled "pre-sale: charge before building, deliver in 7 days"; DM template approved by Jenil; buyer list marked go / skip / warm intro by Jenil.
- Accept: the first-offer card has a logged `founder_yes`; the payment link opens and points to the terms page, which loads over HTTPS with all seven legal items and no `[...]` left; Jenil's one-time legal review is logged before the first send (not legal advice); a test payment shows as `verified_test`; a `template_approved` event exists; every person on the list has a `list_mark`; the brain refuses a send event to anyone unmarked, marked skip, or using an unapproved template (test); the brain holds Tokenfi's Stripe key only by reference name.

### M4: user #1 run. First send about Dec 16; day 14 audit Dec 30; day 30 audit Jan 15
- Built: approved buyer list; daily sittings with Send cards from the approved template, one tap each (or "send" in chat); funnel log; daily brief; weekly cost line; audits on day 14 (pace check) and day 30 (verdict).
- Accept: the four audit checks (volume, right buyer and message, follow-ups and funnel logged, offer clear) are answered from logged data, not memory. Sitting metric: sittings done (top 10 cards or more cleared) on at least 24 of 30 days `[D]`, with cards cleared and minutes logged for each. Target: 1 verified paying customer by day 30 `[D]`. A kill verdict needs at least 400 delivered first contacts and at least 10 logged "no" reasons `[D]`.
- Reality check: at reach 50% `[D]`, 225 delivered gives 0.9 expected customers and a 41% chance of none (measure.md). A weak result may be the channel.

### M5: one drill day. Proposed Wed Dec 23 `[D]` (a test-mode day; delivery drill separate)
- All drills on one day, in Stripe test mode where possible: refund path (Chief checks `money`, founder clicks, the next Chief checkin marks it); dispute walk-through (`charge.dispute.created` fixture, Chief tells the founder, evidence pack); forced failure (kill a bot mid-step, replay, no double send); heartbeat (skip a run on purpose, the founder is told at the next Chief checkin); CFO books line matches `money` for that day.
- Delivery drill, only if needed: if no real payment has arrived by Jan 5, CTO delivers on a non-counting live payment (a small live charge Jenil makes, only with Jenil's explicit OK because it is spending, marked `counts_as_proof = false`, refunded after).
- Accept: one dated note with pass or fail per drill.

### M6: user #2. Start by about Jan 4; 14 days to about Jan 18
- Built: one shareable bot-team template of the five bots (Grok Bot template share), plus a getting-started flow that guides the connection of X (plugin OAuth and X Chat PIN), Stripe (key by secret card) and the EarnKit connector.
- Gives only: the idea (or none, then `discover`) and those connections.
- Accept: a non-technical founder completes setup from the template unaided, timed by Jenil, target 30 minutes `[D]`. Inside that, each guided connection is timed on its own. Their one-time legal review is logged. Intake (or `discover` then intake) produces a first-offer card. 14 days with no rescue. Sittings are reported as done out of 14 with minutes; the 24-of-30 check finishes after the gate. If user #2 has no Stripe business, flag before the first sale: payments are `stated` in v1 and EarnKit is never the merchant.

### M7: launch gate. See section 5.

## 5. Launch gate

Target Jan 12, 2027. Latest Jan 26, 2027. Both user gates must pass or there is no launch.
- Gate 1 (user #1): flawless 14 days, day-30 audit done, delivery proven (real or drill).
- Gate 2 (user #2): installed under 30 minutes, 14 days flawless, no rescue.

Honest dates:
- User #1's day-30 audit lands about Jan 15, after the Jan 12 target. Jan 12 is possible only if Jenil accepts gating on the day-14 audit (Dec 30) alone.
- User #2 starting about Jan 4 finishes 14 days about Jan 18. That also misses Jan 12.
- Recommendation (opinion): drop Jan 12 as a target. Decide between about Jan 19 (needs user #2 started by Jan 5, day-30 audit done) and Jan 26 (the safe latest). Pick on Dec 30, after the day-14 audit shows whether user #1's run is healthy.

Launch-time items, not in v1: EarnKit pricing ("pricing is a launch question"), Stripe Connect, per-founder metering, budgets and alerts, terms for EarnKit, abuse and takedown process, admin view.

## 6. Out of scope for v1

LinkedIn; email; x402 and USDC; B2B order forms and invoices; web3 steps; grants and credits channel; EarnKit pricing; Stripe Connect; weekly tune-up; build-in-public and demo video. Also: automated replies, any bulk or automated DM.

## 7. Risks only a real run can retire

1. Reachable share on X Chat. Planning 50% `[D]`, range 25 to 100%. Unknown until Growth runs.
2. Whether Send cards stack across runs so one sitting covers about 25 cards.
3. X account limits even with founder-sent DMs. X's rule on bulk unsolicited DMs was read only through summaries; verify on x.com.
4. The 0.4% send-to-customer rate was measured on human cold outreach, not X DMs `[D]`.
5. Jenil and user #2 keeping the daily sitting (at least 24 of 30 `[D]`) at 10 to 15 minutes.
6. Bots scheduling themselves reliably, with no missed runs.
7. Grok weekly usage with five bots sharing one pool against the 75% stop rule. Two more bots than the three-bot plan, so the essential/non-essential split in section 2 is the lever.
8. The CTO driving Claude Code on the box without rescue.
9. Delivery in 7 days after proof.
10. Stripe restricted-key permissions: exact names; and a non-technical founder finishing the guided Stripe steps unaided (timed in M6).
11. One template carrying a five-bot team: Grok Bot template share copies one bot. Whether one template can bring five bots, or needs five links or the Chief creating the other four, is untested.
12. `discover` proposing 3 ideas a founder with no idea will actually pick and sell.

## 8. Old M1-only kickoff prompt (SUPERSEDED by section 9; do not use, its paths are from the CTO bot box)

```
You are building milestone M1 of the EarnKit v1 "brain" for Jenil Thakker. EarnKit is not launched. Work in the local clone /workspace/earnkit. Stay within M1 only.

READ FIRST, in this order:
1. /workspace/earnkit/CLAUDE.md
2. /workspace/earnkit/docs/codebase-context/architecture-guide.md and code-map.md
3. /workspace/cto/plans/earnkit-v1-master-plan.md (sections 1 and 4, M1)
4. /workspace/cto/plans/v03-decisions-spec.md (binding, except where this master plan v3 differs: five bots, `discover` stage, one global playbook version, no 24h Chief alert path, silence is never a go, approvals are per template and per buyer list, pre-sale instead of an offer page)
5. The playbook at /workspace/cto/playbook/ (headings are `### <stage> · <Role>`)
Also read apps/frontend/lib/v5/mcp.ts, apps/frontend/app/mcp/route.ts, apps/frontend/db/schema.sql and one recent *-plan.md and *-sdd-ledger.md in docs/design-docs-and-implementation-plans/ to copy the house format.

PROCESS (CLAUDE.md): before any code, write the design doc, the `-plan.md` and the `-sdd-ledger.md` in docs/design-docs-and-implementation-plans/ in the repo's format. Show Jenil the plan summary and wait for his yes before coding.

BUILD (M1 only):
- Four tables in apps/frontend/db/schema.sql (CREATE TABLE IF NOT EXISTS): projects, runs, events, money. Columns per section 1 of the master plan. events has UNIQUE (project_id, idempotency_key). money has UNIQUE stripe_event_id. The Stripe key is stored by secret NAME only.
- Code in apps/frontend/lib/brain/, tests beside it as <name>.test.ts.
- MCP tools `checkin` and `report` registered in lib/v5/mcp.ts behind a feature flag (off by default). Do not register `money` yet (that is M2).
- checkin(role): one step from the playbook for the project's stage and role, limits, next_due, heartbeat flag field (empty for now).
- report(role, outcome, events, cost): stores the run and events; side-effect events use intended then done; on a repeated key return duplicate true.
- Playbook loader: parse markdown by stage + role and serve the matching section. One global playbook version, logged on each checkin event. No per-project playbook_version column.
- Enums: projects.stage = discover|intake|validate|build|sell|deliver|killed. runs.role = chief|researcher|cto|growth|cfo. Overdue is a status flag on runs; no separate alert path.
- Untrusted rule: inbound text is stored with source=untrusted, never put in the instruction field; a side-effect event triggered only by untrusted text is rejected.
- Founder-yes gates: a stage change (including discover -> intake and intake -> validate) is stored only if a `founder_yes` event for that gate exists. Silence is never a go; a pending gate is returned in checkin as "remind the founder in the daily brief".
- Send guard: a `send_dm` event is accepted only if the recipient has a `list_mark` of go (or is a mutual contact approved for a warm intro) and the payload names an approved `template_approved` version. Otherwise reject with a reason.

TESTS TO WRITE (names are required):
- "duplicate idempotency key returns duplicate true and does not double-write"
- "done without intended is rejected"
- "untrusted text never appears in the instruction field"
- "side-effect event triggered only by untrusted text is rejected"
- "checkin serves the step for stage and role" (cover each of chief, researcher, cto, growth, cfo; include stage discover for researcher)
- "global playbook version is logged on checkin"
- "stage change without founder_yes is rejected"
- "send_dm to an unmarked or skipped buyer is rejected"
- "send_dm with an unapproved template version is rejected"
- "existing find tool is untouched" (the existing find and track tests pass unchanged; the tool list with the flag off is identical to before)
- "brain tools are absent when the flag is off"
`pnpm test` and `pnpm lint` must both be green.

ACCEPTANCE: all tests above pass; no existing test edited to loosen it; a short script or test calls checkin('chief') on a seeded project in intake and gets the intake step, and checkin('researcher') on a seeded project in discover gets the discover step; the migration runs twice without error.

CONSTRAINTS:
- Follow CLAUDE.md. Update docs/codebase-context/architecture-guide.md and code-map.md at the end.
- Feature-flag the new tools. Do not change `find` or `track`.
- Full code review (use the code-review skill) before merge; fix findings.
- Do not deploy. Do not push or open a PR without Jenil's explicit yes.
- Never print secrets, keys or env values. Never put a Stripe key in code, tests or docs.
- If the architecture-guide contradicts the master plan on where something goes, stop and ask Jenil.
- End with a short report: what was built, test counts, anything that surprised you.
```

## 9. Full-build kickoff prompt: all v1 code, one session (paste into Claude Code; replaces section 8)

Setup first: unzip `earnkit-v1-build-pack.zip` into the repo root so `docs/earnkit-v1/` holds `master-plan.md`, `v03-decisions-spec.md` and `playbook/`.

```
You are building ALL of the code for EarnKit v1's "brain" for Jenil Thakker, milestones M1, M2 and the code parts of M3, in one session, and you finish it. EarnKit is not launched. Work in this repo.

READ FIRST, in this order:
1. CLAUDE.md
2. docs/codebase-context/architecture-guide.md and code-map.md
3. docs/earnkit-v1/master-plan.md (sections 0, 1, 4 and 7; section 0 explains why EarnKit changed direction, so use it to make judgment calls the spec doesn't cover; section 8 is the old M1-only prompt, superseded by this one)
4. docs/earnkit-v1/v03-decisions-spec.md (binding, except where the master plan differs: five bots, `discover` stage, one global playbook version, no 24h Chief alert path, silence is never a go, approvals are per template and per buyer list, pre-sale in DMs with a Stripe payment link instead of an offer page)
5. The playbook in docs/earnkit-v1/playbook/ (headings are `### <stage> · <Role>`)
Also read apps/frontend/lib/v5/mcp.ts, apps/frontend/app/mcp/route.ts, apps/frontend/db/schema.sql, apps/frontend/app/api/cron/, apps/frontend/proxy.ts, apps/frontend/app/terms/, and one recent *-plan.md and *-sdd-ledger.md in docs/design-docs-and-implementation-plans/ to copy the house format.

PROCESS (CLAUDE.md): before any code, write ONE design doc, ONE -plan.md and ONE -sdd-ledger.md covering all three phases below, in the repo's format. Show Jenil the plan summary and wait for his single yes. After that yes, build Phase A, B and C back to back without stopping to ask again, unless the architecture-guide contradicts the master plan on where something goes (then stop and ask). At the end of each phase, run `pnpm test` and `pnpm lint`, update the ledger, and commit locally.

PHASE A: brain core (M1)
- Four tables in apps/frontend/db/schema.sql (CREATE TABLE IF NOT EXISTS): projects, runs, events, money. Columns per master plan section 1. events has UNIQUE (project_id, idempotency_key). money has UNIQUE stripe_event_id. Stripe keys are stored by secret NAME only.
- Code in apps/frontend/lib/brain/, tests beside it as <name>.test.ts.
- MCP tools `checkin` and `report` in lib/v5/mcp.ts behind the EARNKIT_FLAGS feature flag (off by default).
- checkin(role): one step from the playbook for the project's stage and role, limits, next_due, heartbeat flag.
- report(role, outcome, events, cost): stores the run and events; side-effect events go intended then done; a repeated key returns duplicate true.
- Playbook loader: parse the markdown by stage and role and serve the matching section. One global playbook version, logged on each checkin. No per-project version column.
- Enums: projects.stage = discover|intake|validate|build|sell|deliver|killed. runs.role = chief|researcher|cto|growth|cfo. Overdue is a status flag on runs.
- Untrusted rule: inbound text (DMs, web) is stored with source=untrusted and never placed in the instruction field; a side-effect event triggered only by untrusted text is rejected.
- Founder-yes gates: a stage change is stored only if a `founder_yes` event for that gate exists. Silence is never a go; a pending gate is returned in checkin as "remind the founder in the daily brief".
- Send guard: a `send_dm` event is accepted only if the recipient has a `list_mark` of go (or is an approved warm-intro mutual contact) and the payload names an approved `template_approved` version. Otherwise reject with a reason.

PHASE B: money, cost, missed runs (M2, lighter version)
- Stripe keys already exist (Jenil gave them earlier): test key env var STRIPE_SECRET_KEY, live key env var STRIPE_LIVE_SECRET_KEY. Read only these names; do not ask for new keys. NO webhook in v1.
- report accepts a `payment_reported` event carrying a Stripe charge or payment_intent id. EarnKit verifies it by fetching that object from Stripe read-only (test key for test-mode ids, live key for live ids) and writes one `money` row: succeeded test object gives `verified_test`, succeeded live object gives `verified`, not found or not succeeded is rejected with a reason. A founder-stated payment without an id is stored as `stated`. Idempotent on the Stripe object id. The brain never creates charges or refunds.
- Payment-link check: on each Chief checkin, list checkout sessions completed for the project's stored payment link since the last check (read-only) and verify each the same way, so payments are found without any bot reporting them.
- Refund check: on each Chief checkin, re-fetch `verified` and `verified_test` rows younger than 60 days; if Stripe shows refunded or disputed, flip the row and surface it in that checkin.
- `money` MCP tool behind the same flag: read-only list and status for a project.
- Cost fields on runs (tokens, usd, source) and a weekly cost line per project; Railway cost is a weekly manual line.
- Missed runs, NO cron: runs carry next_due; on Chief's checkin, compute any role whose next_due has passed with no report, mark it overdue in `runs`, and return it as "tell the founder in the daily brief".
- Stripe calls go through one small client module so tests use recorded fixtures; tests never call Stripe.

PHASE C: pre-sale code (M3, code parts only)
- Project fields for the first offer (name, price, promise, delivery days default 7) and the Stripe payment link URL, stored by value; the link itself is made by the founder in Stripe.
- Minimal terms page per project at <slug>.earnkit.com (use proxy.ts and the existing app/terms pattern): renders the seven legal items from docs/earnkit-v1/playbook/offer.md ("Legal minimum") from project fields, labeled "pre-sale: charge before building, deliver in 7 days". It must render no `[...]` placeholder; if any field is missing it returns 404 instead of a half page.
- Events `template_approved` (versioned) and `list_mark` (go / skip / warm_intro) writable through report, plus a `legal_review_logged` event; the send guard also rejects any send before `legal_review_logged` exists for the project.

TESTS TO WRITE (names required):
- "duplicate idempotency key returns duplicate true and does not double-write"
- "done without intended is rejected"
- "untrusted text never appears in the instruction field"
- "side-effect event triggered only by untrusted text is rejected"
- "checkin serves the step for stage and role" (each of chief, researcher, cto, growth, cfo; include discover for researcher)
- "global playbook version is logged on checkin"
- "stage change without founder_yes is rejected"
- "send_dm to an unmarked or skipped buyer is rejected"
- "send_dm with an unapproved template version is rejected"
- "send_dm before legal review is logged is rejected"
- "payment reported twice with the same stripe id creates one verified_test row"
- "completed checkout on the payment link is found on chief checkin"
- "live-mode charge fixture creates a verified row"
- "unknown or unpaid stripe id is rejected"
- "refunded charge flips the money row on chief checkin"
- "disputed charge is surfaced on chief checkin"
- "missed run is flagged overdue on next chief checkin"
- "terms page renders all seven items and no placeholder"
- "terms page with a missing field returns 404"
- "existing find tool is untouched" (find and track tests pass unchanged; the tool list with the flag off is identical to before)
- "brain tools are absent when the flag is off"

DONE MEANS ALL OF:
- Every test above passes; `pnpm test` and `pnpm lint` green; no existing test loosened.
- The migration runs twice without error.
- A script calls checkin('chief') on a seeded intake project and gets the intake step, and checkin('researcher') on a seeded discover project gets the discover step.
- Full code review with the code-review skill, all findings fixed, review clean.
- architecture-guide.md and code-map.md updated; ledger complete.
- One branch, committed locally, with a PR description ready.

CONSTRAINTS:
- Do not deploy. Do not push or open a PR without Jenil's explicit yes.
- Never print secrets, keys or env values. Never put a Stripe key in code, tests or docs. Use Stripe fixtures, never real charges.
- Do not change `find` or `track`.
- Out of scope: bot setup, Jenil's approvals, the bot-team template, LinkedIn, email, pricing.
- End with a short report: what was built per phase, test counts, review result, anything that surprised you, and the exact env var names Jenil must set before the flag is turned on.
```

What stays outside the code session (not Claude Code work): wiring the five bots to `checkin` and `report`, the Stripe payment link (made with the keys Jenil already gave), his DM template and buyer-list approvals, and his one-time legal review. CTO does these from Dec 13.
