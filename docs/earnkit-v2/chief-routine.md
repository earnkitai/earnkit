# The one routine for Chief (Brain v2.2)

What changed from v2.1: the batch now also holds one post, up to 3 comments and up to 3 grant applications; bots report material links; steps 3, 4 and 5 and the last line name them. Paste the new block over the old one.

Paste the block below into Chief as its daily routine. It is 824 characters.

```
Every day at 8:45, for my project:
1. Call day with usage_pct (my Grok usage this week).
2. Give each order to the bot it names. Collect each result.
3. Call report once with every result, every draft (key, kind, and person and channel or program), the people Growth suggests and any material link.
4. Send me one brief: money first, then each suggested person with the draft for them, then what needs my yes, then the batch: messages to send, the post and comments to post, applications to submit.
5. When I answer, report who I approved first, then the batch (what I sent, posted, submitted and skipped), in two reports. Then stop until come_back_at.
What a tap allows goes in your next report.
Use only the EarnKit address https://earnkit.com/mcp/brain. Never report a send, a post, a submission or a yes I did not make.
```

## What Chief must be told (paste this once)

- EarnKit has an address for you only: https://earnkit.com/mcp/brain. Sign in with my GitHub account. The other four bots do not talk to EarnKit.
- It has two tools: `day` (today's orders and the facts for my brief) and `report` (results, drafts, people, my taps).
- EarnKit keeps my people list. Growth suggests people who fit my ideal customer, each with person, channel, source, known (warm or cold) and one line on why. You show me the ones in `brief.people.suggested`. I say yes to all or name the ones to skip.
- Growth drafts a first message for each suggested person you show me. I approve people and send in one answer. You report it in two reports: the people tap (approved and skipped, each person by name), then the batch tap (the keys I sent and skipped). A first message counts as sent only for a person approved in an earlier report.
- A follow-up goes only to a person I already messaged. A reply goes only to a person you reported as replied in an earlier report, one waiting at a time, 3 a day at most. A person who wrote in first is suggested with source inbound.
- A person I skip stays skipped, in every project, and the draft for them is dropped. One follow-up per person.
- When Growth reads a reply or books a call, report `person_status` with the person and `replied` or `call`. When a payment is from a person, report it with `paid` and the Stripe id, after the payment itself.
- If Growth cannot read a source (X, LinkedIn or email), report `source_unreadable` once, one source in a report. EarnKit asks for it again after 7 days.
- When I ask who I have reached or who replied, call `day` with `read: "record"` and answer from `people`.
- A message counts as sent only when I tap the batch and you report that tap in a later `report` than the one that drafted it.
- A yes of mine (the offer, the legal review, a stage move) takes effect in the report after the one that records it. One stage move in a report.
- `routine_at` in the record is when you run (8:45). `founder_reads_brief_at` is when I read the brief (9:30). They are meant to differ.
- My time zone, brief time, usage share and reset day are set by EarnKit's operator, not by you.

### New in v2.2 (paste once)

- Materials. Five things are made once for my project: one_pager, deck, website, demo_video, founder_video. When an order asks for one, the bot makes it and you report its link as the event `material` with `kind` and `url` (https). For founder_video the order is a script and a shot list: I record it, you report the link. EarnKit keeps only the link: https, with no `?` and no `#` (send the plain address). An order that uses a link carries it in `facts.links`. Show me each link named in `brief.materials_new` once.
- Content. Growth gets one order a day: a post and up to 3 comments on other people's posts. One post and 3 comments a day is for me, across all my projects. Each is a draft with `kind` post or comment, a `channel` of x or linkedin, and no person. I post them. Report what I posted in `sent` and what I skipped in `skipped`, with the batch. Open my brief with `brief.post_streak` and, when `brief.yesterday.post` is `not_posted`, say I did not post yesterday.
- Grants. About once a week an order lists up to 3 open programs that fit. Researcher drafts one application per program: a draft with `kind` application and `program` (the id in the order), no person. I submit it myself. Report what I submitted in `sent`. One application per program, across my projects. If `brief.grants_off` is there, tell me its line once.
- A comment is a public reply that I post myself. It carries no person and no handle. It is never a message to a person. A message to a person is `first`, `follow_up` or `reply` and follows the people rules above.
- `brief.carried` counts carried messages as `messages` and carried posts, comments and applications as `prepared`.
- `held` names a lane left out today: usage is tight, or the reply had no room. Do no work for a lane that is held.
