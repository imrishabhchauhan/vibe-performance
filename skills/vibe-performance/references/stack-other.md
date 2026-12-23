---
name: stack-other
owns: [MySQL query traps, MongoDB, SQLite, Django, Python web servers, Rails, Go, PHP and Laravel, Node database drivers and HTTP defaults]
open_when: "the project uses MySQL, MongoDB, SQLite, Django, FastAPI, SQLAlchemy, Rails, Go, PHP, Laravel, or a Node server with pg or Prisma"
not_here: {MySQL schema changes: migrations, PostgreSQL: database, pool size and timeout rules: resilience, profiles and memory limits: cpu-memory, Next.js: stack-nextjs}
---
# Other stacks
Only what differs from the general files. Checked 2026-12: MySQL 8.4 and 26.7, SQLite 3.49, Django 6.1, Rails 8.1, Laravel 12, Go 1.25 and later, Node 24, and the current MongoDB manual. Numbers in brackets come from test runs.

## Traps
**MySQL**
- Page by key with `a >= ? AND (a > ? OR b > ?)`. The row form `(a, b) > (?, ?)` does not use the index range [84,019 rows read against 20]. PostgreSQL is the opposite.
- A text column compared with a number (`phone = 98100`) cannot use its index. Send a string.
- At the default isolation level, an `UPDATE` or `DELETE` whose `WHERE` has no index locks every row it reads, not only the matches [903 locks against 3]. Other writers then time out.
- Every secondary index stores the primary key. A 36-character text id makes all of them larger.
- Each `ALTER` or `CREATE` commits the open transaction, so a failed migration cannot be rolled back. One change per file.

**MongoDB**
- Index order: equality, sort, range. A large `$in` (above 200 values today) behaves like a range, so put it after the sort field.
- Compare `totalDocsExamined` with `nReturned`. `IXSCAN` alone does not mean the index fits.
- A compound index can contain only one array field, and sorting on an array field usually happens in memory. A sort above 100 MB goes to disk or fails.
- Add `_id` to the sort, otherwise pages repeat or miss documents.
- The driver's pool is 100 per client and per process, and waiting for a connection has no limit. Set `waitQueueTimeoutMS`. Create one client per process, not per request.
- A transaction ends after 60 s by default and waits only 5 ms for a lock. Retry the whole transaction on a transient error.

**SQLite**
- Use `BEGIN IMMEDIATE` for a transaction that reads and then writes. With plain `BEGIN` the write fails at once if another writer was in between, and the busy timeout does not help [failed after 0.00 s with a 2 s timeout].
- Versions before 3.51.3 have a rare bug that can damage a WAL file when two connections write or checkpoint at once (also fixed in 3.50.7 and 3.44.6). Check the version your driver ships.
- WAL allows many readers and one writer. It does not work on a network file system, so not on a shared volume between servers.
- A reader that never ends stops the checkpoint, and the WAL file grows without limit.

**Django**
- Behind a transaction pooler set `DISABLE_SERVER_SIDE_CURSORS`, or `iterator()` fails.
- Under ASGI keep `CONN_MAX_AGE` at 0. Use the `pool` option (PostgreSQL, 5.1 and later) and size it for queries in progress per process.
- `iterator()` after `prefetch_related` needs `chunk_size`. Without it Django 5 and later raises `ValueError`; older versions run one query per row again.
- `AddIndexConcurrently` needs `atomic = False` in the migration.
- Queue jobs in `transaction.on_commit`; for work that must not be lost, see the outbox rule in resilience.
- SQLite: `"transaction_mode": "IMMEDIATE"` in `OPTIONS`.

**Python servers**
- `requests` has no timeout by default. `httpx` has 5 s.
- One blocking call inside `async def` stops every request in that process. In FastAPI use plain `def` for blocking code; it then runs in a thread pool.
- SQLAlchemy allows 5 + 10 connections per process. Create the engine after the server forks, or dispose of it in the child. A shared socket mixes answers between requests.

**Rails**
- `find_each` ignores your `order`. Use `cursor:` with `order:`, and end the cursor with a unique column.
- Concurrent index: `disable_ddl_transaction!`. Set `ignored_columns` and deploy before you drop a column.
- Set `enqueue_after_transaction_commit`, or a job can start before its row exists.
- More Puma threads raise latency when the work is Ruby code, because one thread runs Ruby at a time. Add processes for CPU work, threads for waiting. Pool size at least the thread count.

**Go**
- `sql.DB` has no limit on open connections and keeps only 2 idle ones. Set `SetMaxOpenConns` and raise `SetMaxIdleConns` with it, or it reconnects all the time under load.
- With a limit set, a query on `db` inside an open `tx` or an unclosed `rows` can wait forever.
- `http.DefaultClient` has no timeout and keeps 2 idle connections per host. For many calls to one API raise `MaxIdleConnsPerHost`.
- The CPU limit of the container is respected from Go 1.25. The memory limit is not: set `GOMEMLIMIT`.

**PHP and Laravel**
- `chunk()` skips rows when the loop changes the column in the filter. Use `chunkById()`.
- `cursor()` still loads the whole result into PHP's memory through the driver's buffer. For large sets use `lazyById()`.
- The queue worker's `--timeout` must be some seconds shorter than `retry_after` (90 s), or the same job runs twice.
- `after_commit` is off by default for queues.
- PHP-FPM: `pm.max_children` x memory per process must fit in the container. In deploys that never change files in place, `opcache.validate_timestamps=0`, and restart on release.

**Node**
- The HTTP server closes idle connections after 5 s. Behind a load balancer with 60 s set `server.keepAliveTimeout = 65_000`.
- node-postgres: 10 connections, and waiting for one has no limit. Set `connectionTimeoutMillis`. Prisma 7 with the `pg` adapter inherits both; version 6 had its own pool and a 10 s limit.
- `fetch` waits up to 300 s for headers. Pass `AbortSignal.timeout(ms)`.

## Prove
- Pool wait: take all connections, send one more request. It must fail with a clear error in the time you set, not hang.
- Batch loops: count rows before, processed and after. A loop that changes its own filter column shows the gap at once.
- Query count per request: assert it in a test with 1 and with 20 records. Same number or it is N+1.
- Keep-alive: send a request, wait 1 s less than the load balancer's idle timeout, send again on the same connection. A reset is a failure.
