---
name: what-can-i-earn
description: Ask EarnKit what the project in this folder can earn (the grants, hackathons and programs it fits, with every field pre-filled). Use when the builder asks about grants, funding, prizes or programs.
---

# What can I earn?

1. Call the EarnKit `find` tool with `project` filled from this folder, never asking the builder: the name and one
   line on what it does from the README, `repo_url` from the git remote, `live_url` from the README or deploy config,
   the first and last commit dates from git log, `users` true only when you can see real use (analytics or
   download counts the repo or its deploy already shows), and contract addresses only if the project is onchain.
   Reviewers look for verifiable traction and team, so pass the proof you can read instead of asking the builder.
2. Answer in your own words from its reply. Draft each form from its fields; submit only when the builder says yes.
3. After each submission, and each answer about a result, call `track`.
