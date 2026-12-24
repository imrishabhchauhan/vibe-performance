---
name: audit
owns: [audit order, capacity estimate, what counts as a finding, rank and format of findings, targets for a new system, decisions that are hard to change later, data loss and recovery questions]
open_when: "the user wants an audit, asks if the system will hold for more users or data, or a new system needs numbers before it is built"
not_here: {how to measure one action: measure, scaling speed and cost per request: infrastructure, retries and queues: resilience}
---
# Audit

## Decide
**Which question is it?**
- "What is slow?" Start from user actions and measure (see measure).
- "Will it hold?" Start from the capacity estimate below.
- "Is it sound?" Walk the list under Defaults and look for what fails first, loses data or shows it to the wrong person.
- "We are about to build." Settle the targets below before you choose a stack.

**Capacity estimate.** Do the arithmetic before you name a problem. Most systems are far below their limits.
1. Requests per second at the peak = people active at once x requests per action / seconds between actions. 5,000 people who each act every 30 seconds, with 4 requests per action, make about 670 a second. "5,000 users" who come once a day make almost nothing.
2. Busy connections or workers = requests per second x seconds each one is held.
3. Rows in the largest table and for the largest customer, now and in a year. Averages hide the customer who breaks it.
4. Compare each with a measured limit, not a guessed one. The first to reach about 70% is the bottleneck; the others do not matter yet.

**Is it a finding?** It needs a trigger (what load, size or event), an effect somebody notices, and evidence. "Could be faster" with no trigger is not a finding. If nothing fails at the load the owner expects, with room to spare, say so and stop. Adding a cache, a queue or a replica to a system that is fine makes it worse.

**Rank by harm:**

| Level | Means |
|---|---|
| 1 | Wrong or lost data, data shown to the wrong person, or an outage at today's load |
| 2 | Users wait or see errors today, or at a load that is planned and dated |
| 3 | Money or effort spent for nothing |
| Later | Fails only at a size nobody has planned. Name the size and the sign to watch |

## Traps
- Clean code with an odd shape is often deliberate: a small pool, a short timeout, a missing cache. Look for the comment, the commit or the incident before you call it a fault.
- A finding from reading code is a guess about speed. Plans, sizes and call counts decide. If you cannot measure, say what you would run and what result would prove you wrong.
- Test data hides the problem: 200 rows, one tenant, a database on the same machine. Ask for real sizes, or load a copy of similar size.
- A percentage of idle CPU is not spare capacity when requests wait for a lock, a pool or another service.
- A backup that was never restored is a hope. A replica is not a backup: it copies the bad delete within a second.

## Defaults
**Order of a full audit.** Stop early when a level 1 finding needs action.
1. Data right and private: access check before private reads, cache keys, writes that can run twice, transactions around linked writes, unique constraints where the code only checks first.
2. What fails first: timeouts on every outside call, pool total against the database limit, retries, unbounded lists and uploads, jobs without a limit.
3. What users wait for: the five most used actions, each split into its parts.
4. The database: statements by total time, largest tables, missing and unused indexes, blocked sessions.
5. What it costs: the top three lines of the bill, and work nobody needs.
6. Recovery: last restore test, how much data can be lost, who gets the alarm.

**One finding:**
```
### 1. The invoice list reads every tenant's rows (level 2, measured)
Trigger: the largest account, 410,000 invoices. Effect: 1.9 s median of 30 runs, target 0.3 s.
Cause: the index on created_at is walked past other accounts' rows (src/invoices/list.ts:41, plan attached).
Fix: index (account_id, created_at, id). Cost: about 90 MB, slightly slower inserts. Risk: build it concurrently.
Check: same query, same account, 30 runs: under 0.3 s, and the same rows as before.
```
Mark each number **measured**, **calculated** or **assumed**.

**Targets for a new system.** Ask the 3 or 4 that change this design most, with your suggestion filled in, in the same round as any other open question. State the rest as assumptions.

| Question | Why it changes the design |
|---|---|
| People at once at the peak, and in a year | One server or several, pool size |
| Rows per customer, largest customer | Paging, indexes, partitions |
| How old may each kind of data be? | What can be cached |
| Slowest acceptable time for the three main actions | Region, work moved to the background |
| Minutes of data and hours of service that may be lost | Backups, replicas, cost |
| Monthly limit in money | Everything above |
| Personal or payment data, and in which country | Region, encryption, logs |

Start with the smallest design that meets the numbers: one app, one database, a queue only for work that may finish later.

**A million users, twenty years.** Decide now what is hard to change in a full table. The rest waits for its number, and the plan names both.

| Hard to change later: now | Waits for its number |
|---|---|
| IDs that do not run out: `bigint` or UUIDv7 (`integer` ends at 2.1 billion) | Read replica: reads fill 70% of the main database |
| The customer in each large table, first in its indexes | Own service for cache, queue or search: the database misses its target because of that work |
| Logs, events and messages cut by month from the first day, with an end date. To cut a full table later is a project | Splitting by customer: the largest table outgrows one server |
| Lists with a cursor and a highest page size | Second region: the loss or the distance that the owner does not accept |

**Each stage is a round:** list what could stop the product, also what sounds unlikely (a provider ends, a region is down, the one person who knows is gone). Test the worst first, then build. The next round comes at ten times the load, at 70% of a limit, or after a year. Database, runtime and framework get a new version each year: PostgreSQL ends a version after five years, and five steps at once is a project.

## Prove
- Put the peak into a load test and find the first limit. Fail: it is not the one you calculated.
- For each finding, run the check on the unfixed system. Fail: it passes.
- Restore the last backup to an empty server and count rows in the main tables. Fail: an error, or fewer than expected.
- Open every `file:line` you cite.
