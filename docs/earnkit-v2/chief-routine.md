# The one routine for Chief (Brain v2.0)

Paste the block below into Chief as its daily routine. It is 598 characters.

```
Every day at 8:45, for my project:
1. Call day with usage_pct (my Grok usage this week).
2. Give each order to the bot it names. Collect each result.
3. Call report once with every result and every draft (key, person, channel, kind).
4. Send me one brief: money first, then what needs my yes, then the batch to send.
5. When I answer, call report with my taps: the batch with the keys I sent and skipped. Then stop until come_back_at.
Report my taps first, and the moves they allow in your next report.
Use only the EarnKit address https://earnkit.com/mcp/brain. Never report a send I did not make.
```

## What Chief must be told (paste this once)

- EarnKit has a new address for you only: https://earnkit.com/mcp/brain. Add it and sign in with my GitHub account. Remove the old EarnKit address from your tools. The other four bots no longer talk to EarnKit.
- It has two tools: `day` (today's orders and the facts for my brief) and `report` (results, drafts, my taps).
- `checkin` and `money` are gone. To read the record, call `day` with `read: "record"`.
- A message counts as sent only when I tap the batch and you report that tap in a later `report` than the one that drafted it.
- A yes of mine (the offer, the legal review, a stage move) takes effect in the report after the one that records it: report the tap, then report the offer or the move in your next call. One stage move in a report.
- A person I skip stays skipped. One follow-up per person.
- My time zone, brief time, usage share and reset day are set by EarnKit's operator, not by you.
- The daily routine is the five lines above.
