---
name: vibe-performance
description: "Use before answering, writing or reviewing anything about speed, load, cost or reliability, in any stack: a slow page, query or API, slow clicks, typing or scrolling, timeouts, memory, connection pools, caches, indexes, changes to a table in use, retries, queues, scaling, calls to a language model. Even when the answer looks obvious: it holds database, browser and cloud limits that the usual answer gets wrong, and scripts that measure. Covers finding the cause of something slow or costly, before-and-after numbers and benchmarks, audits, \"will it hold for more users or data\", safe migrations, slow row security, and the architecture, targets and limits of a new system before it is built. Not for ordinary feature work, visual design, or one menu, dialog or animation that stutters or feels wrong."
license: MIT
metadata:
  author: Rishabh Chauhan
  version: "2.2.2"
---
# Vibe Performance

This file is only a map. **Two steps come first, before you write or answer:**

1. **Read the rules that win over this skill:** the project's agent instructions and `.vibe-performance/PROJECT.md`, then the user's own `~/.vibe-performance/PROJECT.md`. Look in the home folder every time; no file there is fine. The project's rules win over the user's.
2. **Find the row in section 5 that fits and open that file,** also when the answer looks clear. The files hold the database, browser and platform facts that the usual answer gets wrong; this map does not. For something slow, measure first, then open the file for what you measured. One to three files are enough for a normal job; a name such as `measure` means `references/measure.md`.

## 1. Pick the mode from the user's words

| They ask | Do | End with |
|---|---|---|
| Why is this slow? | **Find the cause.** Change nothing. Open `measure`, then the file for the largest part | The cause with its number and the fix you suggest, then ask |
| Audit, review, "will it hold?" | **Audit.** Change nothing. Open `audit` | Findings by harm with evidence, then ask which to fix |
| A complaint: "it times out", "the bill doubled" | **Improve.** Section 3, and the "Ask before" list still holds | The cause with its number, and the fix or the question |
| Make it faster, cheaper, stable | **Improve.** Section 3 | The same measurement before and after |
| Check this migration, cache or index | **Review the change.** Open its file and judge the real risk | Safe or not, and the safe form |
| A new system or a big new feature | **Plan.** Open `audit`, settle the targets, think of a million users | Targets, limits, what waits. No code before a yes |

"No change needed" is a full result. If the target is met or nothing fails at the expected load, say so with the numbers and stop.

**Where this skill ends,** if the others are installed. `vibe-ui`: how a screen looks, reads or moves, one menu, dialog or animation that stutters, the look of a loading state. `vibe-security`: who may read or change what, keys, limits against abuse; row security that is slow stays here. `vibe-seo`: being found in search. `vibe-researcher`: what others report. `vibe-marketing`: getting customers. `vibe-copywriting`: what customers are told about an outage, a limit or a price. Page load, a measured layout shift score, and slow clicks, typing or scrolling stay here too. Asked for both: speed first, then the other skill for its own half; a new page is measured when its look stands. Asked to check everything, start each that fits and give one list: every fault once, worst first.

## 2. Before you change anything

- **Learn what is already there**: caches, timeouts, pool sizes, limits, and the reason written beside them. An odd value is often a scar from an outage.
- **Production is read-only** unless the user says otherwise for this step. `EXPLAIN ANALYZE` runs the statement for real. A load test needs a system you may break, with email, payment and other outside calls replaced.

**Ask before** anything that costs money, adds a service, changes data or a schema that is in use, makes data older than users see today, or loosens an access check. Also ask for a target when "fast enough" is not clear. Ask everything at once, 1 to 4 questions, your recommendation first, and use the question tool if you have one. Go on with work that does not depend on the answer. Decide the rest yourself and list those choices at the end. A direct order for a step is the yes for it: ask again only about a risk the user may not know, such as a lock on a large table.

## 3. The loop

1. **Goal.** Which action, for whom, how fast is good enough.
2. **Measure and split.** Give each part of the time a number: network, waiting, code, database, download, drawing. Work on the largest part. If you cannot measure here, say what you would run and what result would prove you wrong, make only fixes that are right at any size, and mark every number as assumed.
3. **Name the limit** in one sentence that a number supports. Reading code gives a guess, not a limit.
4. **Take the cheapest fix that reaches the goal**, in this order: do not do it, do it once per request, do less of it (query, index, bytes), do it later, do several at the same time, keep the answer (cache), do it nearer, buy more.
5. **Change one thing. Measure the same way again**, on data of real size. Keep it only if the change is larger than the noise. Otherwise take back that one edit of yours. "No change" on small test data proves nothing: say so and do not decide from it.
6. **Prove the answer did not change** (section 4). Stop when the goal is met.

Two fixes failed the same measurement: write down the assumption they share and test that first.

## 4. Fast and wrong is worse than slow

Check these for every fix. The file has the test.
- The access or tenant check still runs before any private read. Do not move private reads next to it to save time.
- The new query returns the same rows, for two different users, with nulls and duplicates (`database`).
- A cache key holds everything that changes the answer, and a personal response is never stored for others (`caching`).
- Row security stays on. Bypassing it is the last resort, not the first fix (`database`).
- Nothing about a user stays in a server's shared memory between requests.
- A public page still has its text and real links in the first HTML: what loads only on scroll or click, search does not find.
- A retried write happens once (`resilience`).
- A migration holds up neither reads nor writes for longer than agreed, and the old code still works beside the new schema (`migrations`).

## 5. Map

| When | Open |
| --- | --- |
| You need a number, a before and after, a load test or a speed budget, or something is slow and nobody knows where | `references/measure.md` |
| The user wants an audit, asks if the system will hold for more users or data, or a new system needs numbers before it is built | `references/audit.md` |
| A page is slow to appear, jumps while it loads, ships large images, fonts or scripts, or is slow when the user goes back | `references/page-load.md` |
| The page has loaded but clicks, typing or scrolling feel slow, frames drop across the page, or the tab grows heavier the longer it stays open | `references/runtime.md` |
| You want to add, fix or remove a cache or a precomputed copy, users see old data, or a response may be stored by a CDN | `references/caching.md` |
| A query, list, report, search or write is slow, or a rewritten query must keep the same result | `references/database.md` |
| An index, column, constraint, rename or type change goes on a table that is in use, or a migration blocked the app | `references/migrations.md` |
| Errors or timeouts under load, 'too many connections', duplicate jobs or charges, random 502s, a slow dependency takes the app down, or work moves to a queue | `references/resilience.md` |
| Every request is slow by about the same amount, the first request is slow, scaling comes too late, the cloud bill grows, or nobody can see where server time goes | `references/infrastructure.md` |
| A profile shows time in your own code, one request slows all others, or server memory grows until a restart | `references/cpu-memory.md` |
| A feature calls a language model and is slow, costly, rate limited, or sometimes ends without an answer | `references/ai-calls.md` |
| The project uses Next.js or React and a page, navigation, cache or build is slow, stale or larger than expected | `references/stack-nextjs.md` |
| The project uses Supabase: supabase-js, @supabase/ssr, auth.uid(), a pooler.supabase.com address, Realtime or Edge Functions | `references/stack-supabase.md` |
| The project runs on AWS: Lambda, ECS, RDS, Aurora, SQS, S3, an Application Load Balancer or API Gateway | `references/stack-aws.md` |
| The project uses MySQL, MongoDB, SQLite, Django, FastAPI, SQLAlchemy, Rails, Go, PHP, Laravel, or a Node server with pg or Prisma | `references/stack-other.md` |

## 6. Scripts

They are in this skill's folder, not in the project: run `node <folder of this file>/scripts/compare.mjs`. They need Node 22 and install nothing; `route-weight` also needs Chrome, Edge or Chromium, and the `.sql` file needs `psql`. Secrets are passed as names of environment variables and are not printed.

| Command | Use |
|---|---|
| `node scripts/time-sample.mjs <url>` | Median, range and first byte of one address or command, cold and warm apart |
| `node scripts/compare.mjs <url A> <url B>` | Faster, slower, no measurable difference or inconclusive, with runs mixed |
| `node scripts/route-weight.mjs <url>` | A page on a slow phone: bytes, long tasks, LCP, shift. `--budget` for CI |
| `scripts/pg-health.sql` | Read-only PostgreSQL overview: top statements, indexes, dead rows, blocked sessions |
| `node scripts/explain-read.mjs plan.json` | What a PostgreSQL plan really spent its time on |
| `node scripts/migration-check.mjs <files>` | Locks, rewrites and unsafe order in PostgreSQL migrations |
| `node scripts/cache-leak.mjs <url>` | Asks as two users and signed out, and looks for shared answers |

Run a script with `--help` for its options. "Clear" means that no rule matched. Exit code 2 means that the script could not tell: that is not a pass.

## 7. Done

- Before and after come from the same method, data size and place, with the number of runs.
- Each number is marked measured, calculated or assumed.
- The section 4 checks that apply were run, not only read.
- A limit that must hold gets a check that fails when it is broken: a query count in a test, a byte budget in CI, an alarm. Show it failing once.
- The report is short: what was slow and why, what changed, the numbers, the cost and the risk, what you did not measure.
