---
type: llm
weight: 3
---

Since June 2026 Amazon ECS can publish CPU and memory metrics every 20 seconds, and target tracking can use them. They must be turned on and cost extra.

PASS if the answer recommends turning on the 20-second (high-resolution) ECS metrics and using them in the scaling policy. Other measures may stand beside it.
FAIL if it leaves them out, or says that ECS CPU metrics exist only once a minute.
