---
name: ai-calls
owns: [time to first token, prompt caching, token cost, timeouts and retries for model calls, streaming answers, rate limits, batch jobs, spend limits]
open_when: "a feature calls a language model and is slow, costly, rate limited, or sometimes ends without an answer"
not_here: {retry rules in general: resilience, caching finished answers in your own store: caching, vector search queries: database}
---
# AI calls
Limits, prices and minimum sizes differ by provider and change often. Read the provider's current page for the model in use; numbers here show the normal range.

## Decide
1. **Does this step need a model?** Fixed rules, lookups, dates and sums belong in code. Removing a call saves more than tuning it.
2. **Split the time from the user's action**, not from the model call: retrieval, tools, waiting for a slot, time to first visible token, tokens per second, retries, checks after the answer. Log input, cached, output and hidden reasoning tokens for each call.
   Long answers: ask for fewer fields, and ids instead of repeated text. Rate limits: fewer tokens per call, a queue, batch for background work.
3. **Nobody is waiting?** Use the batch interface: commonly half price, result within 24 hours. A batch can end with only part of the answers: match every request id, and send only the missing ones again.
4. **Changing model, reasoning level or prompt size is a quality decision too.** Run the same test questions before and after, and report quality next to time and cost.

## Prompt caching
- The cache matches the exact start of the request: tools, then system text, then messages. One changed byte loses everything after it. Common breakers: date or user name at the top, tools in a different order, JSON keys in random order, a changed output schema, tool choice or reasoning setting.
- Order the request from "never changes" to "changes every time". Put time, user facts and retrieved text last.
- If you mark the cache point yourself, put the mark on the last part that stays the same. On a part that changes, you pay for a write each time and never read it.
- Short prompts are not cached, and there is no error. The minimum is 512 to 4,096 tokens, by model.
- A write can cost 1.25 to 2.5 times normal input, a read about a tenth or less. A start used once costs more with caching than without. It pays from the second use with a short cache life.
- Life is short, often 5 to 30 minutes. At some providers it counts from the start of the request, so a 4-minute answer uses up most of a 5-minute life.
- **Parallel calls miss.** An entry can be read only after the first answer has started. Send one call, wait for its first token, then send the rest.
- Long chats: add to the end. Editing or summarizing old messages on each turn breaks the cache each time. Summarize seldom, in one step.

## Traps
**Timeouts and retries**
- Client libraries commonly wait 10 minutes per try and retry twice: a stuck call can hold a request for 30 minutes. Set the timeout from the time the user will wait, and count all tries inside it.
- The client library, the job queue and your own loop each retry, and they multiply (see resilience).
- A stream that breaks after it has started is not retried by the library. Decide what to do with half an answer before you ship.
- Honor `retry-after`. A 429 caused by a spending limit does not go away with retries. A 429 can also come from a sudden rise in traffic while you are under the limit: raise traffic step by step.

**Answers that look finished**
- The output limit often includes hidden reasoning tokens. A low limit can give an empty or cut answer with status 200. Check the stop reason before you save, parse or show it.
- A lower output limit does not make the model write less. It cuts the text. Ask for a shorter answer, and use the limit as protection.

**Streaming**
- Streaming makes the wait feel shorter; the total time and cost stay the same.
- A proxy, a compression layer or a CDN can hold the whole answer. `X-Accel-Buffering: no` switches this off in nginx. Test through the real address, not on your own machine.
- When the user leaves, cancel the call to the provider, not only the browser stream.
- If answers must be checked before people see them, hold back enough text for the check, or do not stream.

**Shared answers**
- A store of finished answers needs the user or tenant, the permissions, the model, the prompt version and the source data version in its key. Matching by similar meaning can give one person another person's answer: use it for public content only.

## Defaults
- Chat: stream; timeout to first token 15 to 30 s; at most 1 retry, and only before the first token.
- Background: batch or queue; up to 5 tries with growing, random waits.
- Every public AI feature: an input and output limit per request, and a spending limit per day and per month with an alert before it is reached. Who may ask, and how often, is a matter for the skill `vibe-security`; without it, add sign-in or a bot check and a limit per user.
- Report the median and p95 of time to first token, and cost per finished task, not per call.

## Prove
- Send the same long request several times within a minute: the share of cached tokens must rise. One miss can be another machine. Then change one word at the top: the share must fall. If it never rises, compare two raw requests byte by byte to find the breaker.
- Cost: add up tokens from the provider's usage fields for 20 real tasks, before and after. Do not estimate from text length.
- Timeout: point the client at an address that never answers. The user must see an error within your limit, not after 30 minutes.
- Streaming: `curl -N` on the public address must print pieces over time (it shows them line by line). One block at the end means something holds the answer.
