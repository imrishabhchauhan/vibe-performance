# Sources: database, migrations, resilience, infrastructure, CPU and memory, Supabase, AWS, other stacks

Checked 2026-12-23. "Test PG" is an own run on a temporary PostgreSQL 19.0 server on Windows 11, "Test MySQL" on a temporary MySQL 26.7.0 server, "Test Node" on Node 24.19, "Test SQLite" on SQLite 3.49.1. Test data had 5,000 to 500,000 rows. `PG/` stands for https://www.postgresql.org/docs/current/ and `MY/` for https://dev.mysql.com/doc/refman/8.4/en/.
MongoDB, Django, Rails, Laravel, Go, Supabase and AWS lines come from the official pages only. They were not run.

| File | Claim | Source URL or test | Checked |
|---|---|---|---|
| database | Rank by total time; `total_exec_time` | PG/pgstatstatements.html | 2026-12-23 |
| database | Owners and superusers skip row security; views use the owner's rights unless `security_invoker`; materialized views have none | PG/ddl-rowsecurity.html , PG/rules-privileges.html , PG/sql-createview.html ; Test PG: table 1 row, default view 2, invoker view 1, materialized view 2 | 2026-12-23 |
| database | `EXPLAIN ANALYZE` runs writes; `SET LOCAL` outside a transaction only warns | PG/using-explain.html ; Test PG: insert left 1 row, 0 after rollback; warning seen | 2026-12-23 |
| database | Time and rows are per loop; `rows` has decimals from 18 | PG/using-explain.html , https://www.postgresql.org/docs/18/release-18.html ; Test PG: 10.00 x 2,000 loops = 20,000 rows | 2026-12-23 |
| database | `(tenant, x)` index against a walk of the `x` index | Test PG: 498,000 rows removed and 142.6 ms, then 0.063 ms | 2026-12-23 |
| database | Extended statistics repair estimates of columns that move together | PG/planner-stats.html ; Test PG: estimate 1, actual 2,000, after 2,107 | 2026-12-23 |
| database | `Heap Fetches` rise when vacuum is behind | PG/indexes-index-only-scans.html ; Test PG: 10,152 after an update | 2026-12-23 |
| database | No automatic index on the referencing side of a foreign key; slow parent delete | PG/ddl-constraints.html ; Test PG: 1,134 ms to 1.07 ms | 2026-12-23 |
| database | Row security: wrapped call runs once; with a row column it runs per row | https://supabase.com/docs/guides/troubleshooting/rls-performance-and-best-practices-Z5Jjwv ; Test PG, 200,000 rows: 200,001 calls 275 ms, 1 call 7.1 ms, with index 0.125 ms; with a row column 200,000 calls 2,416 ms | 2026-12-23 |
| database | `= ANY(ARRAY(SELECT f()))` uses the index, `IN (SELECT f())` scans | Test PG: 0.18 ms index scan, 12.6 ms sequential scan with hashed subplan | 2026-12-23 |
| database | Pattern, text search, jsonb and similarity operators are not leakproof, so their GIN index is not used under row security | PG/ddl-rowsecurity.html , PG/sql-createfunction.html ; Test PG: `proleakproof` false for all six functions, no index use even with sequential scans off | 2026-12-23 |
| database | Definer function with tenant check: fixed `search_path` | PG/sql-createfunction.html ; Test PG: same 5 rows, 0.46 ms against 12.8 ms | 2026-12-23 |
| database | Policy rewrite keeps the same rows | Test PG: 4 callers (three users, none), 0 differences | 2026-12-23 |
| database | A wider parameter type disables the index | Test PG: `bigint = numeric` and `= float8` gave a sequential scan | 2026-12-23 |
| database | `LIKE 'abc%'` and collation; `text_pattern_ops` | PG/indexes-opclass.html ; Test PG with an ICU collation | 2026-12-23 |
| database | Trigram index needs 3 characters in a row | PG/pgtrgm.html ; Test PG: `%ab%` 126 ms, `%abc%` 0.6 ms | 2026-12-23 |
| database | HOT updates end with an index on the changing column, also `INCLUDE` and partial `WHERE`; not with BRIN | PG/storage-hot.html ; Test PG, 20,000 updates: 100% HOT and 4,461 kB WAL, then 0% and 11 MB | 2026-12-23 |
| database | Skip scan and its limit | PG/indexes-multicolumn.html , https://www.postgresql.org/docs/18/release-18.html ; Test PG: used with 5 distinct values, not with many | 2026-12-23 |
| database | pgvector: index only with `ORDER BY` operator ascending and `LIMIT`; fewer results after an index; `iterative_scan` before 1.0; exact search by `enable_indexscan = off`; tenants share recall | https://raw.githubusercontent.com/pgvector/pgvector/master/README.md | 2026-12-23 |
| database | Row security filter runs after a distance-ordered index | Test PG with a GiST distance index (pgvector was not installed): filter below the index scan, 6,844 rows removed for a small tenant | 2026-12-23 |
| database | An update to the same value writes a new row version; upsert with `IS DISTINCT FROM` does not | Test PG: `ctid` moved, then stayed | 2026-12-23 |
| database | 65,535 parameters; `unnest` insert | PG/limits.html ; Test PG: 20,000 rows, 328 ms with a commit per row, 66 ms with `unnest` | 2026-12-23 |
| database | Ties without a unique sort column repeat or miss rows | PG/queries-limit.html ; Test PG: 2,000 read, 1,500 distinct | 2026-12-23 |
| database | Row form of the page key, its NULL and direction limits; OR form filters | PG/functions-comparisons.html ; Test PG: 4 buffers against 22,001 rows removed; the row with NULL vanished | 2026-12-23 |
| database | Cursor on time alone; cursor cut to milliseconds | Test PG: 25,001 of 100,000 rows read; 687 of 1,000 rows read | 2026-12-23 |
| database | 18: `uuidv7()`. 19: `REPACK (CONCURRENTLY)`, JIT off by default | https://www.postgresql.org/docs/18/release-18.html , https://www.postgresql.org/docs/19/release-19.html , https://www.postgresql.org/docs/19/sql-repack.html ; Test PG: `jit` is off | 2026-12-23 |
| database | `EXCEPT ALL` finds duplicates that `EXCEPT` hides; `NOT IN` with NULL; `ON` to `WHERE`; double join | PG/queries-union.html ; Test PG: 0 against 1 difference; 0 rows; 3 to 2 rows; sum 200 against 100; `json` has no equality | 2026-12-23 |
| migrations | Table of rewrites | PG/sql-altertable.html ; Test PG: file number of the table before and after each statement | 2026-12-23 |
| migrations | A waiting `ALTER` blocks later reads; `lock_timeout` limits it | PG/explicit-locking.html , PG/runtime-config-client.html ; Test PG: plain `SELECT` waited over 2 s; with 500 ms timeout 344 ms | 2026-12-23 |
| migrations | `CREATE INDEX CONCURRENTLY`: transaction block, INVALID index, `IF NOT EXISTS`, partitions, waits for older transactions | PG/sql-createindex.html ; Test PG: each case, invalid index grew from 1.1 to 2.3 MB when the build failed late, `lock_timeout` left an invalid index | 2026-12-23 |
| migrations | Foreign key `NOT VALID` blocks writes on both tables; `VALIDATE` needs its own transaction; `NOT NULL ... NOT VALID` from 18 | PG/sql-altertable.html , https://www.postgresql.org/docs/18/release-18.html ; Test PG | 2026-12-23 |
| migrations | `timestamp` to `timestamptz` depends on the session time zone | PG/sql-altertable.html ; Test PG: 03:00 against 12:00 UTC from the same value; no table rewrite in UTC, index rebuilt | 2026-12-23 |
| migrations | "cached plan must not change result type"; new enum value in the same transaction | Test PG: both errors seen | 2026-12-23 |
| migrations | MySQL: lock queue and one-year default; instant, in place and copy; 64 or 255 row versions; `VARCHAR` 256-byte limit | MY/metadata-locking.html , MY/server-system-variables.html , MY/innodb-online-ddl-operations.html , MY/alter-table.html ; Test MySQL: reader waited 1.5 s, `varchar(63)` in place, `varchar(64)` and `bigint` need a copy | 2026-12-23 |
| migrations | gh-ost does not support foreign keys | https://raw.githubusercontent.com/github/gh-ost/master/doc/requirements-and-limitations.md | 2026-12-23 |
| migrations | ORMs keep a column list | https://api.rubyonrails.org/classes/ActiveRecord/ModelSchema/ClassMethods.html | 2026-12-23 |
| migrations | Backfill by key range against `IS NULL LIMIT` | Test PG, 400,000 rows: 1,840 ms against 4,845 ms | 2026-12-23 |
| migrations | `scripts/migration-check.mjs` reads files as text; meaning of "clear" | The script's own help text | 2026-12-23 |
| resilience | Pool size: cores x 2 start, lock-up formula | https://raw.githubusercontent.com/wiki/brettwooldridge/HikariCP/About-Pool-Sizing.md | 2026-12-23 |
| resilience | What transaction pooling loses; `max_prepared_statements` | https://www.pgbouncer.org/features.html , https://www.pgbouncer.org/config.html ; Test PG: session advisory lock survives a commit | 2026-12-23 |
| resilience | Tenant setting stays on the connection or is lost | PG/sql-set.html ; Test PG: `set_config(..., false)` stays, `true` outside a transaction is lost without an error | 2026-12-23 |
| resilience | PostgreSQL timeouts are off by default | PG/runtime-config-client.html ; Test PG: all 0 | 2026-12-23 |
| resilience | A query goes on after its client is gone | PG/runtime-config-connection.html ; Test PG: active 4 s after the client was killed | 2026-12-23 |
| resilience | An old transaction stops cleaning in every table | PG/routine-vacuuming.html ; Test PG: 5,000 dead rows not removable in another table | 2026-12-23 |
| resilience | MySQL lock wait timeout rolls back the statement only | MY/innodb-parameters.html ; Test MySQL: first update saved by the later commit | 2026-12-23 |
| resilience | Keep-alive below the idle timeout gives 502; 60 s and 5 s | https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html , https://nodejs.org/api/http.html | 2026-12-23 |
| resilience | Retries multiply (64), 10% retry budget, refuse early | https://sre.google/sre-book/addressing-cascading-failures/ , https://sre.google/sre-book/handling-overload/ | 2026-12-23 |
| resilience | Repeat the whole transaction on `40001` and `40P01` | PG/mvcc-serialization-failure-handling.html | 2026-12-23 |
| resilience | Jitter; one retry layer | https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/ | 2026-12-23 |
| resilience | Idempotency: key from the caller, compare parameters | https://docs.stripe.com/api/idempotent_requests , https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/ | 2026-12-23 |
| resilience | Second insert waits, then returns no row | Test PG: waited 1.48 s, 0 rows | 2026-12-23 |
| resilience | `UPDATE ... IN (... LIMIT ... SKIP LOCKED)` can claim too many | Test PG: 2,000 claimed with a forced nested loop plan (the default plan claimed 10); `ARRAY` and `MATERIALIZED` claimed 10 | 2026-12-23 |
| resilience | Age of the oldest message; catch-up time | https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/ | 2026-12-23 |
| resilience | Unfinished upload parts are billed; delete by rule | https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html | 2026-12-23 |
| infrastructure | Local token check does not see sign-out | https://supabase.com/docs/guides/auth/sessions , https://supabase.com/docs/guides/auth/signout | 2026-12-23 |
| infrastructure | The browser user can edit a cookie; `HttpOnly` does not protect the value | https://www.rfc-editor.org/rfc/rfc6265.txt | 2026-12-23 |
| infrastructure | Cold starts under 1% in steady traffic; CPU grows with memory | https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html , https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html | 2026-12-23 |
| infrastructure | Kubernetes: percentage of the request, 15 s, 5 minutes | https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/ | 2026-12-23 |
| infrastructure | CPU limit pauses the process; `nr_throttled` | https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/ , https://docs.kernel.org/admin-guide/cgroup-v2.html | 2026-12-23 |
| infrastructure | `WAIT FOR LSN` in 19 | https://www.postgresql.org/docs/19/release-19.html ; Test PG: `\h WAIT` | 2026-12-23 |
| infrastructure | Percentiles cannot be averaged; label rules | https://prometheus.io/docs/practices/histograms/ , https://prometheus.io/docs/practices/naming/ | 2026-12-23 |
| infrastructure | Sampling at the start loses rare slow requests | https://opentelemetry.io/docs/concepts/sampling/ | 2026-12-23 |
| infrastructure | `Server-Timing` is visible | https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Server-Timing | 2026-12-23 |
| infrastructure | Bind values in slow-query logs; `auto_explain` cost | PG/runtime-config-logging.html , PG/auto-explain.html | 2026-12-23 |
| cpu-memory | All speed numbers (objects, arrays, maps, sort, JSON, worker, pattern) | Test Node | 2026-12-23 |
| cpu-memory | 4 shared threads; pattern risk | https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop | 2026-12-23 |
| cpu-memory | Event loop delay; snapshot memory; memory flags | https://nodejs.org/api/perf_hooks.html , https://nodejs.org/api/v8.html , https://nodejs.org/api/cli.html | 2026-12-23 |
| cpu-memory | Slices keep the parent; profile lost on kill; leak rounds | Test Node: 281 MB, 250 MB, 0 after a copy; no file after `kill -9`; four rounds each | 2026-12-23 |
| cpu-memory | JVM heap 25%; Go memory limit and its margin | https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html , https://go.dev/doc/gc-guide | 2026-12-23 |
| stack-supabase | `getUser`, `getClaims`, keys, key cache | https://supabase.com/docs/reference/javascript/auth-getclaims , https://supabase.com/docs/reference/javascript/auth-getuser , https://supabase.com/docs/guides/auth/signing-keys | 2026-12-23 |
| stack-supabase | Token life, `session_id` check and its limit | https://supabase.com/docs/guides/auth/sessions | 2026-12-23 |
| stack-supabase | Claims change with a new token | https://supabase.com/docs/guides/auth/custom-claims-and-role-based-access-control-rbac | 2026-12-23 |
| stack-supabase | `setAll` cache headers | https://supabase.com/docs/guides/auth/server-side/nextjs | 2026-12-23 |
| stack-supabase | Policy form, `TO`, extra filter | https://supabase.com/docs/guides/database/postgres/row-level-security , https://supabase.com/docs/guides/troubleshooting/rls-performance-and-best-practices-Z5Jjwv | 2026-12-23 |
| stack-supabase | Advisor numbers and CLI | https://supabase.com/docs/guides/database/database-advisors | 2026-12-23 |
| stack-supabase | 1,000 rows; role time limits; plan setting | https://supabase.com/docs/reference/javascript/select , https://supabase.com/docs/guides/database/postgres/timeouts , https://supabase.com/docs/guides/api/query-plans | 2026-12-23 |
| stack-supabase | Addresses, modes, prepared statements, postgres.js pipeline | https://supabase.com/docs/guides/database/connecting-to-postgres , https://supabase.com/docs/guides/database/postgres-js | 2026-12-23 |
| stack-supabase | Realtime: checks per subscriber, one thread, 3,000, delete events | https://supabase.com/docs/guides/realtime/postgres-changes , https://supabase.com/docs/guides/realtime/subscribing-to-database-changes | 2026-12-23 |
| stack-supabase | Channel permission is kept until a new token | https://supabase.com/docs/guides/realtime/authorization | 2026-12-23 |
| stack-supabase | Function region; uploads over 6 MB; 60 s CDN delay; disk budget; replicas | https://supabase.com/docs/guides/functions/regional-invocation , https://supabase.com/docs/guides/storage/uploads/resumable-uploads , https://supabase.com/docs/guides/storage/cdn/smart-cdn , https://supabase.com/docs/guides/platform/compute-and-disk , https://supabase.com/docs/guides/platform/read-replicas | 2026-12-23 |
| stack-aws | Pinning rules, `SET LOCAL` and `set_config`, stored functions, 16 KB, MySQL | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy-pinning.html | 2026-12-23 |
| stack-aws | Pinned metric; idle pinned clients; enhanced logging | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy.monitoring.html , https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy-connections.html , https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy-creating.html | 2026-12-23 |
| stack-aws | Credit metrics | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-metrics.html | 2026-12-23 |
| stack-aws | Lambda: CPU, start phase, freeze, connections, 1,000 per 10 s | https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html , https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html , https://docs.aws.amazon.com/lambda/latest/dg/best-practices.html , https://docs.aws.amazon.com/lambda/latest/dg/lambda-concurrency.html | 2026-12-23 |
| stack-aws | SnapStart limits and unique values | https://docs.aws.amazon.com/lambda/latest/dg/snapstart.html , https://docs.aws.amazon.com/lambda/latest/dg/snapstart-uniqueness.html | 2026-12-23 |
| stack-aws | SQS: 6 times, 5 receives, failed items only, order on FIFO | https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html , https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html | 2026-12-23 |
| stack-aws | Maximum concurrency against reserved concurrency; 9 messages sent to the dead-letter queue | https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-scaling.html , https://aws.amazon.com/blogs/compute/introducing-maximum-concurrency-of-aws-lambda-functions-when-using-amazon-sqs-as-an-event-source/ | 2026-12-23 |
| stack-aws | gp2 and gp3 numbers; storage cannot shrink | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Storage.html , https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIOPS.Autoscaling.html | 2026-12-23 |
| stack-aws | Aurora serverless scaling and auto-pause | https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2.how-it-works.html , https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2.setting-capacity.html , https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-auto-pause.html | 2026-12-23 |
| stack-aws | Load balancer 60 s and 1 MB; API Gateway 29 s and 30 s | https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html , https://docs.aws.amazon.com/elasticloadbalancing/latest/application/lambda-functions.html , https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-execution-service-limits-table.html , https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html | 2026-12-23 |
| stack-aws | ECS 20-second metrics, 386 s to 109 s | https://aws.amazon.com/about-aws/whats-new/2026/06/amazon-ecs-faster-autoscaling/ | 2026-12-23 |
| stack-aws | S3: signed URL life, `content-length-range`, parts | https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html , https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sigv4-HTTPPOSTConstructPolicy.html , https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html | 2026-12-23 |
| stack-aws | NAT price, free gateway endpoints, zone traffic | https://aws.amazon.com/vpc/pricing/ , https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html , https://aws.amazon.com/blogs/architecture/overview-of-data-transfer-costs-for-common-architectures/ | 2026-12-23 |
| stack-aws | SDKs retry by themselves | https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html | 2026-12-23 |
| stack-other | MySQL page key, text compared with a number | MY/row-constructor-optimization.html , MY/range-optimization.html , MY/type-conversion.html ; Test MySQL: 84,019 rows against 20 | 2026-12-23 |
| stack-other | MySQL locks every scanned row without an index | MY/innodb-locks-set.html ; Test MySQL, 900 rows: 903 record locks against 3, another row's update timed out | 2026-12-23 |
| stack-other | MySQL secondary index holds the primary key; DDL commits | MY/innodb-index-types.html , MY/implicit-commit.html | 2026-12-23 |
| stack-other | MongoDB index order, `$in` at 201, plans, arrays, sort memory, order | https://www.mongodb.com/docs/manual/tutorial/equality-sort-range-guideline/ , https://www.mongodb.com/docs/manual/reference/explain-results/ , https://www.mongodb.com/docs/manual/core/indexes/index-types/index-multikey/ , https://www.mongodb.com/docs/manual/reference/method/cursor.sort/ | 2026-12-23 |
| stack-other | MongoDB pool and transactions | https://www.mongodb.com/docs/manual/administration/connection-pool-overview/ , https://www.mongodb.com/docs/manual/reference/connection-string-options/ , https://www.mongodb.com/docs/manual/core/transactions-production-consideration/ | 2026-12-23 |
| stack-other | SQLite `BEGIN IMMEDIATE`, WAL limits | https://www.sqlite.org/lang_transaction.html , https://www.sqlite.org/wal.html ; Test SQLite: failed after 0.00 s with a 2 s busy timeout; immediate form waited and worked | 2026-12-23 |
| stack-other | `iterator()` after `prefetch_related` without `chunk_size` is an error from Django 5.0 | https://docs.djangoproject.com/en/dev/internals/deprecation/ | 2026-12-23 |
| stack-other | Django lines | https://docs.djangoproject.com/en/6.1/ref/databases/ , https://docs.djangoproject.com/en/6.1/topics/async/ , https://docs.djangoproject.com/en/6.1/releases/5.1/ , https://docs.djangoproject.com/en/stable/ref/models/querysets/ , https://docs.djangoproject.com/en/stable/ref/contrib/postgres/operations/ , https://docs.djangoproject.com/en/stable/topics/db/transactions/ | 2026-12-23 |
| stack-other | Python timeouts, async, SQLAlchemy pool | https://requests.readthedocs.io/en/latest/user/advanced/ , https://www.python-httpx.org/advanced/timeouts/ , https://fastapi.tiangolo.com/async/ , https://docs.sqlalchemy.org/en/20/core/pooling.html | 2026-12-23 |
| stack-other | Rails lines | https://api.rubyonrails.org/classes/ActiveRecord/Batches.html , https://api.rubyonrails.org/classes/ActiveRecord/Migration.html , https://guides.rubyonrails.org/active_job_basics.html , https://guides.rubyonrails.org/tuning_performance_for_deployment.html | 2026-12-23 |
| stack-other | Go lines | https://pkg.go.dev/database/sql , https://go.dev/doc/database/manage-connections , https://pkg.go.dev/net/http , https://go.dev/doc/go1.25 , https://go.dev/doc/gc-guide | 2026-12-23 |
| stack-other | PHP and Laravel lines | https://laravel.com/docs/12.x/queries , https://laravel.com/docs/12.x/eloquent , https://laravel.com/docs/12.x/queues , https://www.php.net/manual/en/install.fpm.configuration.php , https://www.php.net/manual/en/opcache.configuration.php | 2026-12-23 |
| stack-other | Node keep-alive, pool, Prisma, `fetch` limits | https://nodejs.org/api/http.html , https://node-postgres.com/apis/pool , https://www.prisma.io/docs/orm/prisma-client/setup-and-configuration/databases-connections/connection-pool , https://raw.githubusercontent.com/nodejs/undici/main/docs/docs/api/Client.md ; Test Node: `keepAliveTimeout` 5,000 ms | 2026-12-23 |
| stack-other | SQLite before 3.51.3 can damage a WAL file when two connections write or checkpoint at once; fixed also in 3.50.7 and 3.44.6 | https://www.sqlite.org/wal.html (section 11) | 2026-12-23 |
| stack-other | InnoDB: row locks by isolation level; a lock wait timeout undoes the statement unless `innodb_rollback_on_timeout` is set | MY/innodb-transaction-isolation-levels.html , MY/innodb-error-handling.html | 2026-12-23 |
| stack-aws | RDS storage grows by at least 10% per step | https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_ModifyDBInstance.html | 2026-12-23 |
| stack-aws | Visibility timeout: 6 times the function timeout is advice, only "not shorter" is checked | https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html | 2026-12-23 |
| stack-supabase | A signed URL that was opened can be served from the CDN after its token ended | https://supabase.com/docs/guides/storage/cdn/smart-cdn | 2026-12-23 |
| database | `REPACK (CONCURRENTLY)` takes a full lock at the end; older snapshots see an empty table | https://www.postgresql.org/docs/19/sql-repack.html | 2026-12-23 |
| database | HOT updates stay possible with only BRIN indexes on the column, from 16 | https://www.postgresql.org/docs/release/16.0/ | 2026-12-23 |
| database | Extended statistics are filled by the next `ANALYZE`; `ROLLBACK` does not undo sequences | PG/sql-createstatistics.html , PG/functions-sequence.html | 2026-12-23 |
| resilience | Outbox: write the message with the data, send it afterwards | https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html | 2026-12-23 |
| resilience | A provider forgets old idempotency keys | https://docs.stripe.com/api/idempotent_requests | 2026-12-23 |
| migrations | A foreign key takes SHARE ROW EXCLUSIVE on both tables, also with NOT VALID | PG/sql-altertable.html , PG/explicit-locking.html | 2026-12-23 |
| stack-supabase | supabase-js: no time limit by default, `db.timeout`, `.abortSignal()`, up to 3 repeats for GET, HEAD and OPTIONS only | https://github.com/supabase/supabase-js (PostgrestClient.ts, PostgrestBuilder.ts, types.ts) | 2026-12-24 |
| infrastructure | A check of dependencies can take every server out at once | https://aws.amazon.com/builders-library/implementing-health-checks/ | 2026-12-24 |
| infrastructure | `SIGTERM` during a deploy; `npm start` as first process | https://docs.aws.amazon.com/AmazonECS/latest/developerguide/load-balancer-connection-draining.html , https://github.com/nodejs/docker-node/blob/main/docs/BestPractices.md | 2026-12-24 |
| resilience | A job that selects by exact date loses the night on which it did not run; batches | Model test 2026-12-24: at least one model left it out without the file | 2026-12-24 |
| audit | PostgreSQL supports a major version for five years; `integer` ends at 2,147,483,647 | https://www.postgresql.org/support/versioning/ , https://www.postgresql.org/docs/current/datatype-numeric.html | 2026-12-24 |
| audit | Log table cut by month, and what waits with its number | Model test 2026-12-24: left out in 2 of 2 runs without the file | 2026-12-24 |

## Defaults without a source
These are starting values, worded as defaults in the files: page query limit 5 s, pool wait 1 to 3 s, 2 retries, backfill batches of 5,000 keys and under 1 s, token life 5 to 60 minutes for normal reads, "CPU under half of elapsed time means waiting", "nothing above 5% means stop".

## Left out because not confirmed
- Gunicorn worker and timeout defaults (the page did not load).
- A 65 s keep-alive default in Node: the current page and Node 24 show 5 s.
- The name of the bill line that holds NAT and zone traffic.
- A size limit on a signed `PUT` upload.
- Exact share of cold starts on platforms other than AWS Lambda.
