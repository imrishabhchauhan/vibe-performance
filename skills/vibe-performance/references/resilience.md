---
name: resilience
owns: [connection pools, timeouts, retries, idempotency, job queues, scheduled jobs, backpressure, large uploads]
open_when: "errors or timeouts under load, 'too many connections', duplicate jobs or charges, random 502s, a slow dependency takes the app down, or work moves to a queue"
not_here: {slow SQL: database, lock timeouts during schema changes: migrations, adding servers or regions: infrastructure, cache stampedes: caching, model provider limits: ai-calls}
---
# Resilience

## Decide
1. **What runs out first?** Connections, CPU, memory, a provider's limit, or the queue. More servers in front of a full database make it worse.
2. **How long may the whole request take?** Give each inner step less time than the step around it: client, load balancer, app, pool wait, query.
3. **Who retries?** One layer only. Count the retries already inside SDKs, HTTP clients and queues.
4. **Is the operation safe to repeat?** If not, no retry until it has an idempotency key.
5. **Queue or refuse?** A queue helps with bursts. If work always arrives faster than it is done, a queue only makes the failure later.

## Traps
**Pools**
- Connections in use = times per second that code takes one x seconds it keeps it: 200 x 0.02 = 4. The time includes app work and outside calls between the first query and the commit.
- Total = pool size x processes x instances, twice during a rolling deploy, plus workers, cron and admin tools. Check that against the database limit.
- A bigger pool is often slower. Start near (database cores x 2) in total, then test both sides of it.
- Code that holds one connection and asks the same pool for a second can lock up the whole app. Usual form: `db.query` inside a `tx` callback, which also runs outside the transaction. Pass `tx` everywhere. If two are truly needed, minimum pool = threads x (connections per thread - 1) + 1.
- Parallel queries in one request each take a connection. Set a limit, and keep the access check before any private read.
- Transaction pooling loses `SET`, `LISTEN`, session advisory locks, SQL `PREPARE`, and temporary tables after the commit. PgBouncer passes protocol-level prepared statements only when `max_prepared_statements` is above 0.
- **Tenant leak:** `SET` or `set_config(..., false)` stays on the connection, so the next request can run as the previous tenant. Use `SET LOCAL` inside a transaction for every request. Outside a transaction the local form is lost at once, without an error from `set_config`.

**Timeouts**
- PostgreSQL's `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout` and `transaction_timeout` (17+) are off by default. Set them per role, not for the whole server; dumps and migrations need longer.
- A client timeout does not stop the query. PostgreSQL keeps running it after the client is gone, so retries pile up. Set the server timeout a little below the client's.
- No outside call (payment, email, model, HTTP) inside a database transaction. It holds locks and a connection, and dead rows in every table of that database wait for it.
- MySQL: by default a lock wait timeout rolls back the statement, not the transaction. A later `COMMIT` saves the first half. Roll back in the error path.
- The app server's keep-alive must be longer than the load balancer's idle timeout, or you get random 502s with nothing in the app log. Many balancers use 60 s; some app servers close after 5 s.

**Retries**
- 4 attempts at each of 3 layers are 64 calls to the database.
- Retry on connection errors, 429, 502, 503, 504, and database codes `40001` and `40P01`. For those two, repeat the whole transaction with its decisions, not the last statement.
- A timeout means "unknown", not "failed". The first attempt may still finish.
- Follow `Retry-After`.

**Idempotency**
- The caller creates the key once per intent (one checkout, one import) and keeps it for retries. A key made inside the retry loop does nothing.
- "Look up, then insert" has a race. Use a unique constraint on `(tenant, operation, key)` and `INSERT ... ON CONFLICT DO NOTHING RETURNING`. No row back means someone else has it: read their result, after the access check of this caller. Without that check, or without the tenant in the key, a guessed key returns another person's stored response.
- Store a hash of the parameters. Same key with other parameters is an error.
- The second caller waits until the first commits. So commit an "in progress" row first, make the outside call, then save the result. Pass the same key to the provider and store its reference. After a crash the lease ends, not the record: ask the provider what happened before you try again, because it forgets old keys and would charge twice.

**Queues**
- Write a job that must run in the same transaction as the data (outbox table) and send it from there. Queued before the commit, a fast worker does not find the row, or a rollback leaves a job for nothing. Queued after it (`on_commit` hooks), a crash in between loses the job: fine only for work that may be lost.
- Delivery is at least once. The lease must be longer than the slowest run, or two workers do the same job.
- `UPDATE jobs ... WHERE id IN (SELECT id ... LIMIT 10 FOR UPDATE SKIP LOCKED)` can claim far more than 10, because the plan may run the subquery again per row [2,000 claimed in a test]. Use `= ANY(ARRAY(SELECT ...))` or a `MATERIALIZED` CTE.
- Alarm on the age of the oldest job. Queue length says little, and a dead-letter alarm comes too late.
- One hour of outage needs double capacity for an hour to catch up. Cap workers so that catch-up does not overload the database, and drop work nobody waits for any more.

**Scheduled jobs**
- Select by state, not by the clock: `due_at <= now() AND sent_at IS NULL`. "Trial ends in exactly 3 days" loses everybody of the night on which the job did not run.
- Claim a batch, finish and mark each row, stop before the platform's time limit. The next run takes the rest.

**Uploads**
- Send large files straight to storage with a short-lived signed URL. The server picks the object key, under a tenant prefix.
- Do not trust the browser's size or type. Limit the size in the signed request, then check size and first bytes before the file is used.
- Resume in parts. Delete unfinished parts with a storage rule; they are often billed.

## Defaults
- Retries: 2 after the first try, exponential wait with full random jitter, and a retry budget of 10% of calls.
- Pool wait: 1 to 3 s, then a clear error. Query: 5 s for a page, longer only for named jobs. Outside call inside a page: 2 to 3 s, and the page shows without it.
- Overload: a fixed limit of requests in progress, then 503 with `Retry-After`. Refuse early, before the expensive work.
- Limits per account. Limits per IP address block whole schools and offices.

## Prove
- Hang test: point the dependency at a server that accepts and never answers. The request must fail within its limit, and other pages must still work.
- Double submit: send the same key 20 times in parallel. One row, one charge, 20 equal answers.
- Kill the worker in the middle of a job. The job runs again and the result is right once.
- Two tenants, pool size 1, requests in turn. Each sees only its own rows.
- Under load, log pool wait apart from query time. If waits grow while queries stay fast, the pool or the hold time is the problem.
