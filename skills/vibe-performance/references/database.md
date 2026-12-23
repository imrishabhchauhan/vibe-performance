---
name: database
owns: [query plans, index choice and index cost, paging, row security speed, text and vector search, write cost, proof that a rewritten query returns the same rows, PostgreSQL version facts]
open_when: "a query, list, report, search or write is slow, or a rewritten query must keep the same result"
not_here: {building an index or changing a table on a live database: migrations, pools and timeouts and job claims: resilience, regions and replicas: infrastructure, MySQL and MongoDB and SQLite: stack-other}
---
# Database
PostgreSQL facts. Numbers in brackets come from test runs on 100,000 to 500,000 rows. They show scale only.

## Decide
1. **Rank by total time, not by slowest call.** `scripts/pg-health.sql` (read-only) lists statements by total time, plus missing, unused and duplicate indexes, dead rows and blocked sessions.
2. **Get the plan as the real caller**, with real parameters and data size. Superusers skip row security, and table owners too unless it is forced, so their plan differs.
   ```sql
   BEGIN;
   SET LOCAL ROLE app_role;                          -- plus the app's user or tenant setting
   SELECT set_config('app.user_id', '<id>', true);
   EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) <query>;
   ROLLBACK;                                         -- ANALYZE runs writes for real
   ```
   `ROLLBACK` does not take back sequence numbers or calls to the outside. Without `BEGIN`, `SET LOCAL` only warns. Feed the JSON to `scripts/explain-read.mjs`.
3. **Match the fix to the plan:**

| Plan shows | Fix |
|---|---|
| Many rows removed by filter, few kept | Index: equality columns, then sort, then range |
| `ORDER BY x LIMIT n` walks the `x` index past other tenants' rows | Index `(tenant, x)` [142 to 0.06 ms] |
| Estimate 10x or more away from actual | `ANALYZE`. Still off: `CREATE STATISTICS (dependencies, mcv)` on columns that move together, then `ANALYZE` again [estimate 1, actual 2,000; after: 2,107] |
| `Sort Method: external merge Disk` | Fewer rows or columns first, then `SET LOCAL work_mem` for that query |
| Index-only scan with high `Heap Fetches` | Vacuum is behind on that table |
| `Trigger for constraint` holds the time on a delete | Index the child's foreign key column [1,134 to 1 ms] |
| Plan is fast, the call is slow | Lock, pool or distance, not SQL |

### Slow row security: safe order
Stop when it is fast enough. Steps 1 to 4 keep the access rule.
1. Index the policy column. Repeat the same filter in the query itself.
2. Wrap calls that do not depend on the row: `user_id = (select current_user_id())` [200,001 calls and 275 ms to 1 call and 7 ms; with the index 0.1 ms]. A wrapped call that takes a row column still runs per row [2,416 ms].
3. Turn membership around: fetch the caller's teams, not each row's members. `team_id = ANY(ARRAY(SELECT my_teams()))` uses the index [0.2 ms]. `team_id IN (SELECT my_teams())` runs the function once but still scans the table [12.6 ms].
4. For search, narrow by the policy column first. `LIKE`, `ILIKE`, `@@`, `@>` and similarity are not leakproof, so under row security their GIN index is not used at all.
5. Still slow: one `SECURITY DEFINER` function with the access check inside, a fixed `search_path`, full schema names, and `EXECUTE` for the app role only.
6. After a yes: a server role that bypasses row security for that one query, with every rule of the policy in the SQL. Test two roles of one tenant, a second tenant and signed out.

Never mark a function `LEAKPROOF` for speed: errors then show hidden rows.

## Traps
**Plans**
- `actual time` and `rows` are averages per loop: multiply by `loops`. In a parallel plan that product is work, not elapsed time. Before version 18 `rows` is rounded, so `rows=0 loops=1000` can hide hundreds of rows.

**Access**
- A view reads with its owner's rights unless `security_invoker = true`. A materialized view has no row security, so a precomputed copy needs its own access check.

**Indexes**
- A wider parameter type disables the index: `bigint_col = 5::numeric` casts the column. Check what type the driver sends.
- `LIKE 'abc%'` uses a normal B-tree only under the `C` collation. Otherwise add an index with `text_pattern_ops`.
- `LIKE '%abc%'` needs a `pg_trgm` GIN index. A pattern with fewer than 3 characters in a row has no trigram and reads the whole index [126 ms against 0.6], so set a minimum length.
- An index that mentions a changing column (`last_seen`, `updated_at`) ends cheap HOT updates of that column. `INCLUDE (col)` and a partial index with `col` in its `WHERE` count too; BRIN does not (16+) [100% HOT to 0%, WAL 4.5 to 11 MB].

**Vector search (pgvector)**
- Row security and every `WHERE` run after the approximate index, so a small tenant gets too few results or none, without an error. Few rows per tenant: B-tree on the filter column, exact search. Many: one partition per tenant. Before pgvector 1.0 also set `hnsw.iterative_scan = strict_order`.
- Only `ORDER BY embedding <=> $1 LIMIT n` uses the index. `ORDER BY 1 - (embedding <=> $1) DESC` reads the table.
- The index changes the results. Compare with exact search (`SET LOCAL enable_indexscan = off`).

**Writes**
- An update to the same value still writes a new row version. Upserts: `DO UPDATE ... WHERE t.v IS DISTINCT FROM excluded.v`.
- One statement takes at most 65,535 parameters. Send arrays: `INSERT ... SELECT * FROM unnest($1::int[], $2::text[])`.

**Paging**
- End every `ORDER BY` with a unique column. With tied values, two pages can use different plans and repeat or miss rows [500 of 2,000 rows missed].
- Page by key: `WHERE (created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT n`, index on the same columns. A cursor on `created_at` alone lost 75% of rows with 200 rows per timestamp.
- Do not expand the row form to `a < x OR (a = x AND id < y)`: it filters inside the index [22,001 extra rows]. MySQL needs the opposite, see stack-other.
- The row form drops rows with NULL in a key column and cannot mix ASC and DESC.
- Keep the cursor's full precision. `timestamptz` has microseconds, a JavaScript `Date` has milliseconds [313 of 1,000 rows skipped]. Send the text value.
- A cursor is user input. Apply the tenant filter on every page.

**Versions (checked 2026-12)**
- 18: `uuidv7()`, which shows the creation time to anyone who sees the id.
- 19: `REPACK (CONCURRENTLY)` rebuilds a bloated table while reads and writes go on, with a short full lock at the end. Transactions that began before it then see an empty table. JIT is off by default; before 19, look for a high `JIT` time in plans.

## Prove
**Same rows.** Run as two users from two tenants and as a signed-out caller, on data with NULLs and duplicates:
```sql
WITH old AS MATERIALIZED (<old>), new AS MATERIALIZED (<new>)
SELECT 'missing' AS diff, * FROM (TABLE old EXCEPT ALL TABLE new) a
UNION ALL SELECT 'extra', * FROM (TABLE new EXCEPT ALL TABLE old) b;
```
Any row is a failure. Plain `EXCEPT` hides duplicates: it found 0 differences when an `EXISTS` became a `JOIN` that returned an extra row. Order is not checked, so also compare `row_number()`. Cast `json` to `jsonb`. Break the new query once: the check must fail.

Usual causes: `NOT EXISTS` turned into `NOT IN` (one NULL returns nothing), a filter moved from `ON` to `WHERE`, two one-to-many joins under one `SUM`.

**Same access.** Store the visible ids per test user before and after a policy change and compare them the same way. Test insert, update and delete too.
