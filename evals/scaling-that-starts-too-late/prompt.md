---
max_turns: 15
allowed_tools: [Read, Glob, Grep, Skill]
---

Our ECS service on Fargate uses target tracking on average CPU at 60%. On some days, at times we can't predict, traffic triples within a minute. New tasks only start about 6 minutes later, although a task needs just 25 seconds from start to healthy. We don't want to pay for many idle tasks all day. What should I change?

There is no project folder. Give the full answer in your message.
