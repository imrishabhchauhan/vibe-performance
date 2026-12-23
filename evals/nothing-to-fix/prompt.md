---
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill]
---

Our internal tool has 40 users in one office. Pages answer in 60 to 90 ms, the database is 300 MB on a small managed Postgres at 4% CPU. We expect 60 users next year. A colleague wants to add Redis and split the API into services so that it scales. What should we do first?
