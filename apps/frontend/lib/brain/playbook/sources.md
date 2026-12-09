# Sources (read Dec 8, 2026)

Tags: `[S#]` = YC or Paul Graham primary source. `[M#]` = a named public page or internal guide. `[D]` = EarnKit default, unvalidated (no source).

Method note: YC library pages load by script, so the text was read from the YC blog recap, the video transcript, or Paul Graham's page; transcript sites are listed.

## YC and Paul Graham

| ID | Source | URL | Rule it supports |
|---|---|---|---|
| S1 | Paul Graham, *Do Things That Don't Scale* (2013) | https://paulgraham.com/ds.html | Recruit users by hand ("You can't wait for users to come to you"); do things manually while users are few; delight early users |
| S2 | Paul Graham, *Startup = Growth* (2012) | https://paulgraham.com/growth.html | One weekly growth rate; 5-7% good, 10% exceptional, 1% not figured out; revenue best; "$1000 a month (a typical number early in YC)" |
| S3 | Paul Graham, *Default Alive or Default Dead?* (2015) | https://paulgraham.com/aord.html | Runway test: reach profitability on the money left at the current growth rate |
| S4 | Paul Graham, *How to Get Startup Ideas* (2012) | https://paulgraham.com/startupideas.html | Notice ideas, do not think them up; something a small number of people want a lot; manual first |
| S5 | Paul Graham, *Startups in 13 Sentences* (2009) | https://paulgraham.com/13sentences.html | Launch fast; better a few users love you than many ambivalent |
| S6 | Paul Graham, *Ramen Profitable* (2009) | https://paulgraham.com/ramenprofitable.html | Revenue covering living costs "buys you time" |
| S7 | Michael Seibel, *How to Plan an MVP* (Startup School 2019) | https://www.ycombinator.com/library/6f-how-to-plan-an-mvp · recap https://www.ycombinator.com/blog/startup-school-week-2-recap-michael-seibel-adora-cheung-and-ilya-volodarsky | Launch quickly, talk to customers; lean MVP "weeks not months"; time-box the spec; hold the problem tightly and the solution loosely; landing page plus spreadsheet |
| S8 | Michael Seibel, *Building Product* (Startup School 2018) | https://www.youtube.com/watch?v=C27RVio2rOs · transcript https://rosetta.to/u/ycombinator/michael-seibel-building-product | Charge, start with a price; do not discount ("the number one mistake I see with pre-sales is discounting"); first customers the most desperate and easiest; state the problem in one or two sentences |
| S9 | Gustaf Alströmer, *How to Get Your First Customers* (Startup School) | https://www.ycombinator.com/library/Ip-how-to-get-your-first-customers · video https://www.youtube.com/watch?v=hyYCn_kAngI · transcript https://videotobe.com/play/youtube/hyYCn_kAngI | First customers are the easiest, start with people you know; short plain cold outreach with a call to action; track the funnel; worked funnel 500 sends -> 2 customers (0.4%); too few sends gives no data; money-back guarantee, not a free trial; Brex's first 10 customers |
| S10 | Kevin Hale, *Startup Pricing 101* (Startup School 2019) | https://www.ycombinator.com/library/6h-startup-pricing-101 · recap https://www.ycombinator.com/blog/startup-school-week-7-recap-kevin-hale-on-conversion-rates-and-pricing | Pricing thermometer; value about 10x price; raise 5% at a time until about 20% push back; price too low is the top mistake; the six landing-page questions |
| S11 | Tom Blomfield, *How To Price For B2B* (YC Startup Podcast, Nov 16 2024) | https://podscripts.co/podcasts/y-combinator-startup-podcast/how-to-price-for-b2b-with-tom-blomfield-startup-school | Price about a third of value (25-50%); cost is a floor; credits are cash; no price wars; "first two or three sales are normally the absolute hardest"; 80-90% gross margin |
| S12 | Adora Cheung, *How to Set KPIs and Goals* (Startup School 2019) | https://www.ycombinator.com/blog/startup-school-week-2-recap-michael-seibel-adora-cheung-and-ilya-volodarsky | One primary metric; weekly growth rate; Demo Day companies 20-50% a month; time-box a goal and back out the weekly rate |
| S13 | Eric Migicovsky, *How to Talk to Users* (Startup School 2019) | https://www.ycombinator.com/library/Iq-how-to-talk-to-users · recap https://www.ycombinator.com/blog/startup-school-week-1-recap-kevin-hale-and-eric-migicovsky | Do not pitch in interviews; ask about specific past events, not hypotheticals |

## Public pages and internal guides

| ID | Page | URL | Fact used |
|---|---|---|---|
| M1 | Stripe pricing | https://stripe.com/pricing | 2.9% + 30 cents per successful domestic card transaction; fees are not returned on refunds |
| M2 | Railway plans and pricing | https://docs.railway.com/reference/pricing/plans | Hobby $5, Pro $20 a month (includes the same amount in usage); RAM $10/GB/month, CPU $20/vCPU/month, egress $0.05/GB, volume $0.15/GB/month |
| M3 | Claude plans | https://claude.com/pricing | Pro $20 a month ($17 billed yearly), includes Claude Code; Max $100 (5x Pro usage) |
| M4 | Grok Bot X guide (internal Grok Bot guide) | internal, no URL | X Chat draft cards, PIN, keys, built-in read tools; DM sent only when the founder presses Send; `add_conversation_keys` returns UNAUTHORIZED_REQUESTING_USER when the recipient is not on X Chat |
| M5 | Stripe, merchant of record | https://docs.stripe.com/connect/merchant-of-record | Who is the merchant of record is judged by what the customer sees; the merchant carries tax, disputes and refunds |
| M6 | Stripe Tax for platforms | https://docs.stripe.com/tax/connect | Stripe Tax is the merchant's tax tool |
| M7 | X automation rule summaries (secondary; x.com not read) | https://buzzyx.com/blog/twitter-auto-dm · https://aniya.app/blog/x-automation-rules | Quoted rule: no unsolicited DMs "in a bulk or automated manner"; automated replies and AI reply bots restricted. Verify on x.com |
| M8 | US FTC mail and internet order rule (not read; from recollection; verify with a lawyer) | none | Ship by the stated date, or offer a refund |
| M9 | Stripe docs: restricted API keys; webhooks | https://docs.stripe.com/keys/restricted-api-keys · https://docs.stripe.com/webhooks | Dashboard labels for creating a restricted key (None/Read/Write, shown once, a separate key per mode) and a webhook event destination. Not stated there: permission row names; whether a restricted key can create webhook endpoints |

Searched, not found: a YC number for "early traction". YC's anchors are in S9, S11 and S2 only.
