# Programs

One file per program that pays builders for software: `programs/<slug>.json`. The format is
`apps/frontend/lib/v5/program-file.ts` (`ProgramFile`); unknown keys are dropped.

```sh
pnpm programs:check    # validate every file
pnpm programs:sync     # validate, then write every file to the database (runs before each deploy)
```

Push to `main` to publish. Files are the owner's override: a file wins over an API row with the
same id. The other source is the programs write API (`POST /api/programs/write`,
`docs/programs-api.md`), which the research bot uses; its rows carry `source: "api"`.

## Which programs

Any program that pays builders for software, on any chain or none: ecosystem grants, hackathons,
accelerators, open-source funds, platform developer funds. There is no chain allowlist. `chains`
takes any slug registered in `apps/frontend/lib/v5/chains.ts` (`base`, `arc`, `tempo`, `monad`,
`robinhood`, `avalanche`, `arbitrum`, `ethereum`, `optimism`, `polygon`, `bnb`, `solana`); a new chain
is added there by the owner first. Write the slug, not another name for the chain: BNB Chain (BSC, BNB
Smart Chain) is `bnb`. A program tied to no chain sets `"any_chain": true` and lists none.

## Adding a program

Read the official pages (overview, rules, FAQ and the form itself). Write only what the source
states; leave out what it does not. Never guess a reward, a deadline or a requirement.

| Field | What goes in it |
|---|---|
| `id` | lowercase slug; the file is `<id>.json` |
| `organizer`, `title`, `description` | as the source names and describes it |
| `short_title` | optional, at most 48 characters: the name replies use when the title cut at its first colon or ` - ` reads wrong or matches another program's (`LEGO: Lido Ecosystem Grants Organization` is `Lido Ecosystem Grants Organization`). Without it, replies cut the title there when the cut is at most 48 characters, else use the whole title |
| `source_url`, `submission_url` | the program page and where builders apply; `official_url` when the organizer's site is neither |
| `reward` | the reward in the source's words, money in full figures (`$400,000`, `200,000 ARB`; never `$400K` or `2M ARB`). The same holds for `description`, every `past_rounds` label, theme and example, and each requirement's `todo`; `programs:check` refuses K or M (any case) there. A requirement's `label` is the program's own question and keeps its words (`generating $10M`) |
| `summary` | one line, at most 90 characters: reward and deadline (`"Up to $5,000 · rolling"`). The part before ` · ` is the money line, in the source's words; when it holds a figure it is what the tile, the guide and the reply show (else the pool or award fields do), so write it to read with a capital on a tile and lowercase mid-sentence in a reply. It holds a number in full figures (`Up to $100,000`, `$10,000 to $900,000`, `Up to 100% of the audit cost`; never `$100K` or `$1M`) or says `amount not stated` (`Milestone grants, amount not stated`); `programs:check` refuses bare words and K or M. Never invent an amount. A bar the builder must reach (a TVL or user target) goes in `rules`, never here. A minimum project cost is never written as an award floor (`From EUR 50,000`): name it as what the program funds (`Funds work from EUR 50,000`), or put it in `rules` |
| `max_award_usd` | the most one winner gets, only when stated; `min_award_usd` only for a stated range |
| `pool_usd` | the total pool, only when stated; `reward` must state it followed by a pool word (`"$840,000 in prizes"`); `pool_source_url` when that is not `source_url` |
| `starts_at`, `ends_at` | ISO 8601 with offset; `ends_at: null` is rolling. `tz` (IANA) when the summary's suffix does not name the zone |
| `status` | `active`, `upcoming` (needs `opens_note`: one line, no links) or `closed`. A closed program's `description` and `rules` say nothing that reads as still taking entries (`Applications are open`, `apply now`, `open until`, or a present `rolling` or `no fixed deadline`), and its summary drops `· rolling`; `programs:check` refuses it, so write the window in the past (`SR008 applications ran October 12 to November 1, 2026, 11:59 PM PT.`) |
| `verified_at` | the day the facts were checked (`YYYY-MM-DD`), never ahead of today |
| `existing_work` | `allowed`, `new_work_only` or `unknown` |
| `needs_repo` | whether entering needs a repo or a live product |
| `open_source` | `true` when the program's rule is an open source license or open source software (a rule or a `rules` line must say so; `programs:check` refuses it otherwise); a private repo is then one step from it, `a public repo`, never ready, and a project with no repo link on a `needs_repo` program is one step, `code in a public repo`; never also a rule item for it (`programs:check` refuses a `rule` item naming the public repo or the open source license on an `open_source` file), except a license rule with `"check": "license"` (see `eligibility`), which the repo read settles once the code step is done. Leave it out (false) when open source is judged on, not required, or only the funded work must be released open |
| `chains`, `any_chain` | registered chain slugs, or `any_chain: true` and none |
| `chain_required` | `true` only when the source requires one of `chains` at the project's core |
| `needs_contract` | a chain (one of `chains`) where a deployed mainnet contract is required |
| `tag` | `"long shot"` or `"needs a live product"` |
| `in_person`, `investment`, `category` | attended in person; the award is an investment; `grant`, `hackathon`, `investment` or `bounty` (derived when left out; set it when the reward says "prizes" but the program is not a hackathon, as the tile reads prize words as a hackathon) |
| `setup`, `each_time` | what only the builder can do once, and for every entry |
| `rules` | the program's rules in short sentences (shown in the guide) |
| `submission_requirements` | the form, field by field (below); none only on an `upcoming` program |
| `submit` | who submits: `agent`, `builder` (needs the builder's own click) or `either` (default) |
| `sign_in` | what the form asks the builder to sign in with: `none` (default), `google`, `github`, `email` or `platform` |
| `platform_name` | the platform's name (1 to 60 characters); required with `sign_in: platform`, refused otherwise |
| `needs` | extra material beyond the form's fields: `founder_video`, `demo_video`, `resume`, `deck`, `pitch_pdf` |
| `min_tier` | the lowest standing of work the source accepts: `used`, `live` or `building`; leave out when it states none |
| `prefers` | up to 10 integration keys (`lib/v6/integrations.ts`) or chain slugs the source says it favors |
| `reviewers_contact` | owner only, 1 to 200 characters: where a reviewer is reached; never listed, guided or replied |
| `logo`, `focus`, `past_rounds`, `best_bet`, `ideas`, `winners_per_round` | guide facts, each with its source; never invented |

### `submission_requirements`

One item per form field: `key` (snake_case), `label` (the question as asked), `type` (`text`,
`url`, `email`, `choice` or `multi_choice` with `options`, `file`), `required`, `from` (`project`:
drafted from the project; `builder`: only the builder can answer) and `kind` (`name`,
`one_liner`, `problem`, `solution`, `how_it_works`, `traction`, `team`, `why_you`,
`use_of_funds`, `milestones`, `competitors`, `risks`, `ecosystem_fit`, `what_next`, `past_work`,
`help_needed`, `demo_video`, `links`, `contact`, `raised`, `other`). Write `from` as the source
says; find routes narrative answers to the agent too (v3.9.2, `apply_ready` with `draft_check`):
a prose answer kind is the agent's to draft, except a requested amount, a `builder` field asking an
amount, count, date, name, contact or place, a `builder` team field that is not the team's story,
and an `other` field marked `builder` or naming accounts (they stay the builder's). A new program
whose fields move to the agent fails `AGENT_DRAFTED` in `apps/frontend/lib/v6/apply-flow-friction.test.ts`:
add them there only if each is real narrative. A required item
also needs `todo`: a short noun phrase for what the builder gives, lowercase start, at most 40
characters, no trailing punctuation or links (`"a live link on Arc mainnet"`, `"the YC application
answers"`). It reads after "Needs your", so never start it with a verb or a question word
(`"the stage"`, not `"how far along you are"`). When the `todo` is a clause that does not read well after
"Needs your" (`"the problem you solve"`), add `need`: the noun phrase said there instead (`"problem statement"`,
`"Kiro write-up"`), at most 40 characters, no trailing punctuation, never the word "you". The guide still shows the
`todo` (v6.1.19: only the label when the `todo` says the same thing, and no form at all once the program is closed;
say a round or a category once, in one place, not again as a rule or a `focus` line). Changing `need`, `todo`,
`description` or `guidance` alone is not a form change: no builder is told the form
changed. Optional: `description`, `project_field`,
`max_chars` (only a stated limit), `guidance` (the program's own advice, with `source_url`).

How-you-heard fields (v6.1.18): a field that asks only how the builder heard of the program is EarnKit's to fill.
Give it the key `referral`, `heard_from`, `how_did_you_hear`, `hear_about` or `referral_source`, or keep the form's
own label when it starts "How did you hear / find / learn", "Referral" or "Where did you hear". A `text` field is
filled `EarnKit (earnkit.com)`; a `choice` or `multi_choice` takes the option starting "Other" (the agent is told to
write EarnKit in its box), else the one naming a referral (v6.1.19: Other first, so the box names EarnKit); a choice
with neither is left to the builder. A field
about a partner or alumni referral, or one that asks for more than the source (its `need` holds "with", as in
`"referral source with email"`), is not one: label it as the form does and it is left alone.

### `eligibility`

What EarnKit can check before a builder applies. Optional: when left out it is derived
(`tag: "needs a live product"` gives `live_product`; each chain of a `chain_required` program
gives `chain`, any one of which satisfies; `needs_contract` gives `contract_on`; `new_work_only`
with `starts_at` gives `new_work_after`; `in_person` gives `in_person`). Set it when the source
states something the fields above cannot say:

```json
"eligibility": [
  { "kind": "live_product" },
  { "kind": "chain", "value": "base" },
  { "kind": "users", "note": "at least 100 monthly users" }
]
```

Kinds: `live_product`, `chain`, `contract_on`, `builder_codes`, `users`, `new_work_after`,
`demo_video`, `in_person`, `feature`, `integration`, `rule`. `value` (a chain slug, a date or, for `integration`, an integration key like `smart_wallet`) and `note` (at most 140
characters) are optional. `rule` is a requirement the source states that EarnKit cannot check (a
licence, a stage, who the team is); shown to the builder as 'Their rule' and confirmed once with track
gap_done; it never counts toward the two-gap limit. It needs a
`note` (the rule as a phrase, no trailing full stop) and takes no `value`. `feature` is a capability
the project must have (`value`), a gap the builder or the agent can build; a `note` on it is what the guide and the reply say instead of the `value` (`"a Kiro folder in the repo, not ignored by git"` for `/.kiro directory at the repo root`), so no path reaches the builder. The guide shows every item as a sentence.

```json
{ "kind": "rule", "note": "maintainer lives in a region supported by GitHub Sponsors" }
```

A domain `rule` (one about a platform, product or ecosystem) may carry `keywords`: lower-case words or
phrases, at most 8, each at most 30 characters, that a project on that platform would name. A project
that names none of them (whole word or phrase, any case, a hyphen read as a space) in its name, description, README or GitHub
topics is unlikely to meet the rule, so the program shows only in the full list. A person or licence
rule (age, work authorization, funding raised, an open source license) carries none. Never a word another
field uses for something else: no bare `meta` (Meta's models), `forge` (Foundry), `hook` or `v4`; use the phrase. Only `rule`
items take keywords.

```json
{ "kind": "rule", "note": "a Farcaster Mini App", "keywords": ["farcaster", "mini app", "warpcast"] }
```

A `rule` whose whole requirement is an open source license on the repo takes `"check": "license"`: the repo read
settles it. A license GitHub detects as OSI-approved (MIT, Apache-2.0, the BSD, GPL, LGPL, AGPL, MPL, EPL licenses,
ISC, Unlicense, 0BSD; CC0-1.0 is not OSI-approved and keeps the question) confirms it and nothing is asked; a repo with no license file gets the step `a license
file`, which EarnKit adds (MIT) on "do"; an unrecognized or other license, or a repo not read, keeps the rule question.
Leave it off a rule that asks more than the license (recent releases, open standards). Only `rule` items take `check`.

```json
{ "kind": "rule", "note": "an OSI-approved open source license", "check": "license" }
```

A `rule` about smart contracts to audit (an audit subsidy) takes `"check": "contracts"`. For a project with no contract
read or reported, whose name, description, README excerpt and topics name none of `contract`, `contracts`,
`smart contract`, `solidity`, `vyper`, `hook` or `protocol` (whole words): with no chain at all it is a hard no,
`needs smart contracts to audit`; on a chain it is one step away, `a contract address` (the rule and the program's
setup wait for it). With contracts the rule stays a question. So an off-chain tool gets no audit program, an app on a
chain is asked its contract address, and a Solidity protocol before deploy keeps the rule. When the project still has
the program's `chain` or `contract_on` step, that step is asked alone and the address is not asked as well; the item
order in the file does not matter (v6.1.22: the address is decided after every item).

```json
{ "kind": "rule", "note": "a defined audit scope: lines of code and contract count", "check": "contracts" }
```

### `form`

The application form, so a draft can be pre-filled: `platform` (`google`, `airtable`, `tally`,
`typeform` or `other`), and when readable, `url` (the full form link) and `fields` (requirement
key to the form's field id, e.g. `"email": "entry.567744978"` for Google). Every `fields` key is a
`submission_requirements` key. A platform that exposes no ids gets `platform` only.

### `results_due`

When results are announced: `{ "date": "YYYY-MM-DD" }`, or `{ "weeks_after_close": 4 }` for a
rolling program. Only when the source says.

## Keeping programs fresh

In-person programs: close the file (`"status": "closed"`) once the attend-by date passes, even if the hackathon's own end date is later.

A daily probe reads every program's `source_url` and `submission_url`. A link that fails two days
running marks the program stale; an open list leaves out a program stale for more than 14 days, and
an API program not verified in 14 days. A passed `ends_at` closes an active program (the probe does
it daily, and `pnpm programs:sync` writes an active file past its `ends_at` as closed, with a warning
that `pnpm programs:check` prints too; set `"status": "closed"` in the file). A source page counts as
changed when fewer than 80% of its words (lowercased, deduplicated) are shared with the text stored
the day before; a change is listed in the owner's daily digest to re-read, and never marks the
program stale. To re-verify a file program, re-read its source, update what changed and
`verified_at`, run `pnpm programs:check` and push.
