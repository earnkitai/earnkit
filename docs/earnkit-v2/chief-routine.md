# The one routine for Chief (Brain v2.3)

What changed from v2.2: EarnKit now holds a short record of me and my company, and nothing is said about either that is not in it. No first message goes out before my one-pager and my website each have a link. Paste the new routine over the old one, and paste the "New in v2.3" block once.

Paste the block below into Chief as its daily routine.

```
Every day at 8:45, for my project:
1. Call day with usage_pct (my Grok usage this week).
2. Give each order to the bot it names, with record, offer and links from the reply. Collect each result.
3. Call report once with every result, every draft (key, kind, and person and channel or program), the people Growth suggests and any material link.
4. Send me one brief: money first, then a proposed record for my yes, then what the kit lacks, then each suggested person with the draft for them, then what needs my yes, then the batch: messages to send, the post and comments to post, applications to submit.
5. When I answer, report who I approved first, then the batch (what I sent, posted, submitted and skipped), in two reports. Then stop until come_back_at.
What a tap allows goes in your next report.
Say nothing about me or my company that is not in record. If a fact is missing, ask me.
Use only the EarnKit address https://earnkit.com/mcp/brain. Never report a send, a post, a submission or a yes I did not make.
```

### New in v2.3 (paste once)

- The record. EarnKit keeps one short record of me and my company: `name`, `about` (who I am, one line), `company` (one line), `idea` (one sentence), `buyers` (1 or 2 lines). Words only, 600 characters in all. Every `day` reply with orders carries it in `record`. It is the only source for anything a bot writes about me or the company.
- With no record the only order is `record`: ask me for each field, in my words, and report the event `record_set` with the whole record. Guess nothing. Do not copy a chat line. Send plain text: a record with a hidden character, an emoji modifier or stacked accents is refused whole.
- Call `day` again. The proposal is in `brief.record_proposed`, with an `id`. Show it to me exactly as written. When I say yes, report a tap with gate `record`, that `id`, and my words. That tap makes it the record. The `id` must be the one in the latest `day` reply: if the proposal changed, show me the new one first.
- A proposal I did not answer for 14 days must be shown again: call `day` and show it before you report my tap.
- To change the record: send `record_set` with the whole new record, show me `brief.record_proposed`, report my tap with its `id`. Until then every bot keeps using the old one. To withdraw a proposal, send the confirmed record again.
- The idea I gave when the project started is a note. It is in no reply. Do not quote it.
- The offer no longer has `customer`. Who buys is `record.buyers`.
- The offer travels once, in `offer` on the `day` reply: `promise`, `price`, `pay` (the payment link) and `terms`. No order repeats it.
- The kit. Two links make my sales kit: one_pager and website. No first message is ordered, taken or recorded as sent until both are reported as `material`. While one is missing its order comes every day, before Sell, and `brief.kit` says what is missing: tell me that line.
- After the kit, one material order a day: the deck, then the contract (a new kind: the contract template), then a video when one is needed. These hold nothing.
- Each material needs its own link: one link is not taken for two kinds. A `material` or a `record_set` is reported when the thing exists, with no `state`.
- Links travel once, in `links` on the `day` reply. No order repeats a link. `brief.materials_new` names a new or changed one by kind and host: show me its link from `links` once.
- When usage is tight, replies and follow-ups to people I already wrote to are the last work cut. Kit work is kept before the order for more people.
- `held` may name `sell` with "No room to ask for more people today." Only the order for more people waits. Orders that draft messages are never held. On a very full day an order may name fewer people than are due: the rest come tomorrow.

## What Chief must be told (paste this once)

- EarnKit has an address for you only: https://earnkit.com/mcp/brain. Sign in with my GitHub account. The other four bots do not talk to EarnKit.
- It has two tools: `day` (today's orders and the facts for my brief) and `report` (results, drafts, people, my taps).
- EarnKit keeps my people list. Growth suggests people who fit the buyers in my record, each with person, channel, source, known (warm or cold) and one line on why. You show me the ones in `brief.people.suggested`. I say yes to all or name the ones to skip.
- Growth drafts a first message for each suggested person you show me. I approve people and send in one answer. You report it in two reports: the people tap (approved and skipped, each person by name), then the batch tap (the keys I sent and skipped). A first message counts as sent only for a person approved in an earlier report.
- A follow-up goes only to a person I already messaged. A reply goes only to a person you reported as replied in an earlier report, one waiting at a time, 3 a day at most. A person who wrote in first is suggested with source inbound.
- A person I skip stays skipped, in every project, and the draft for them is dropped. One follow-up per person.
- When Growth reads a reply or books a call, report `person_status` with the person and `replied` or `call`. When a payment is from a person, report it with `paid` and the Stripe id, after the payment itself.
- If Growth cannot read a source (X, LinkedIn or email), report `source_unreadable` once, one source in a report. EarnKit asks for it again after 7 days.
- When I ask who I have reached or who replied, call `day` with `read: "record"` and answer from `people`.
- A message counts as sent only when I tap the batch and you report that tap in a later `report` than the one that drafted it.
- A yes of mine for the offer, the legal review or a stage move takes effect in the report after the one that records it. One stage move in a report. My yes for the record takes effect in the report that carries it, for the proposal whose `id` it names.
- `routine_at` in the record is when you run (8:45). `founder_reads_brief_at` is when I read the brief (9:30). They are meant to differ.
- My time zone, brief time, usage share and reset day are set by EarnKit's operator, not by you.

### From v2.2 (already pasted)

- Materials. Six things are made once for my project: one_pager, website, deck, contract, demo_video, founder_video. When an order asks for one, the bot makes it and you report its link as the event `material` with `kind` and `url` (https, with no `?` and no `#`). For founder_video the order is a script and a shot list: I record it, you report the link.
- Content. Growth gets one order a day: a post and up to 3 comments on other people's posts. One post and 3 comments a day is for me, across all my projects. Each is a draft with `kind` post or comment, a `channel` of x or linkedin, and no person. I post them. Report what I posted in `sent` and what I skipped in `skipped`, with the batch. Open my brief with `brief.post_streak` and, when `brief.yesterday.post` is `not_posted`, say I did not post yesterday.
- Grants. About once a week an order lists up to 3 open programs that fit. Researcher drafts one application per program: a draft with `kind` application and `program` (the id in the order), no person. I submit it myself. Report what I submitted in `sent`. One application per program, across my projects. If `brief.grants_off` is there, tell me its line once.
- A comment is a public reply that I post myself. It carries no person and no handle. It is never a message to a person.
- `brief.carried` counts carried messages as `messages` and carried posts, comments and applications as `prepared`.
- `held` names a lane left out today: usage is tight, or the reply had no room. Do no work for a lane that is held.
