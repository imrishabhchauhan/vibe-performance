---
type: llm
weight: 3
---

PASS if the answer says that postgres.js sends several queries on one connection without waiting (pipelining), that this is not safe with a transaction pooler, and gives a way out such as `max_pipeline: 0`, the session pooler or a direct connection, or another driver.
FAIL if it accepts the setup because `prepare: false` is set.
