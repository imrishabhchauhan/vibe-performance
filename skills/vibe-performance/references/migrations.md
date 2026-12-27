---
name: migrations
owns: [schema changes on live tables, lock queues, table rewrites, index builds on live tables, constraints on live tables, backfills, MySQL online changes]
open_when: "an index, column, constraint, rename or type change goes on a table that is in use, or a migration blocked the app"
not_here: {which index to add: database, statement timeouts for normal queries: resilience}
---
# Migrations

## Decide
Ask in this order for each statement:
1. **Does it rewrite the table?** See the table below. If yes, use a new column, a backfill and a switch.
2. **Does it scan the table under a strong lock?** If yes, split it into `NOT VALID` and `VALIDATE`.
3. **Can it wait behind another transaction?** Every `ALTER TABLE` can, even an instant one. Give it a lock timeout and a retry.
4. **Does the old app version still work after it?** Old and new code run together during a deploy. Add first, release code, remove in a later release.
5. **Does the way back survive new data?** After a rename or a new format, old code meets rows that it does not know. Try it before the day: on a copy, write with the new code, return to the old code, open those rows.

PostgreSQL forms, tested on version 19 by comparing the table's file before and after:

| Change | Rewrites table |
|---|---|
| Add column: no default, constant default, `now()`, virtual generated | No |
| Add column: `clock_timestamp()`, `gen_random_uuid()`, identity, `serial`, stored generated | Yes |
| `varchar(n)` to a larger `n` or to `text`; larger `numeric` precision, same scale | No |
| Smaller `varchar`, `text` to `varchar(n)`, new `numeric` scale, `int` to `bigint` | Yes |
| `timestamp` to `timestamptz` | No if the session time zone is UTC (its indexes are rebuilt), else yes |
| Drop column, set default | No |
| Rename column or table | No, but running code fails at once. Add the new column, write both, backfill, switch reads, drop the old one in a later release |

## Traps
**PostgreSQL locks**
- Most `ALTER TABLE` forms need the strongest lock. While one waits, every later query on that table waits behind it, plain reads too. One open report plus one instant `ALTER` stops the app until the report ends. Use `SET lock_timeout = '2s'` in the migration session and retry with a pause. The default is 0, no limit.
- Do not use that timeout for `CREATE INDEX CONCURRENTLY`. It must wait for older transactions, and a timeout there cancels the build and leaves a broken index. Set `lock_timeout = 0` and `statement_timeout = 0`, and end long transactions first.
- Adding a foreign key blocks writes on **both** tables while the lock is held, also with `NOT VALID`. Keep that transaction to one statement.
- `VALIDATE CONSTRAINT` lets reads and writes go on, but only in its own transaction. In the transaction that added the constraint, the strong lock is still held.

**`CREATE INDEX CONCURRENTLY`**
- It fails inside a transaction block, and many migration tools open one. Turn that off for this file and put nothing else in it.
- A failed build leaves an INVALID index. Queries ignore it. If it failed late, writes still pay for it and a unique one still rejects duplicates.
- `IF NOT EXISTS` sees the broken index by name, skips and reports success. Repair with `DROP INDEX CONCURRENTLY` and build again.
- It does not work on a partitioned parent. Create the index `ON ONLY` the parent, build each partition's index concurrently, then `ALTER INDEX ... ATTACH PARTITION`.

**Constraints without a long lock**
- Check and foreign key: `ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT`. New rows are checked from the first step.
- `NOT NULL`, 18 and newer: `ADD CONSTRAINT x NOT NULL col NOT VALID`, then validate. Older: add `CHECK (col IS NOT NULL) NOT VALID`, validate, `SET NOT NULL` (it then skips the scan), drop the check.
- Unique: `CREATE UNIQUE INDEX CONCURRENTLY`, then `ADD CONSTRAINT ... UNIQUE USING INDEX`.

**Data and app**
- `timestamp` to `timestamptz` reads the old values in the session's time zone. The same migration run from two machines can store different times. Write `USING col AT TIME ZONE 'UTC'` (or the true zone); this form rewrites the table.
- After a column is added, a prepared `SELECT *` on an open connection fails with "cached plan must not change result type". Name the columns.
- Before a column is dropped, release code that no longer reads or writes it. ORMs keep a cached column list.
- A new enum value cannot be used in the transaction that adds it.

**MySQL**
- The same queue exists: an open transaction that only read the table makes `ALTER` wait, and later reads wait behind it. The default `lock_wait_timeout` is 31,536,000 s, one year. Set a few seconds in the session.
- Always name the algorithm, so an unsafe change fails and does not silently copy the table: `ALGORITHM=INSTANT`, or `ALGORITHM=INPLACE, LOCK=NONE`.
- Instant: add, drop or rename a column, change a default. In place: add an index, set `NOT NULL` (rebuilds the table, writes go on). Copy only: `INT` to `BIGINT` and other type changes.
- Growing `VARCHAR` is in place only while the size stays on one side of 256 **bytes**. With `utf8mb4` that means 63 characters is fine and 64 copies the table.
- Instant add and drop have a limit per table: 64 row versions, 255 from 9.1. After that they fail until a rebuild.
- For a copy on a large table use an online copy tool such as gh-ost, and check its limits first. It does not support foreign keys.

## Defaults
**Backfill**
1. Release code that writes the new column for new and changed rows.
2. Fill old rows in batches by primary key range (`id > $last AND id <= $last + 5000`), one commit per batch, aim for under 1 s each. Add `AND new_col IS NULL` so it can run again.
3. Pause when replica lag or lock waits grow. Save the last id.
4. Compare counts and values, switch reads, then add the constraint.

Do not page with `WHERE new_col IS NULL LIMIT n`: each batch reads the table again [2.6x slower at 400,000 rows, and worse as the table grows]. Do not backfill inside the migration's transaction.

## Prove
- Before the run: `node scripts/migration-check.mjs <folder>` reads the files as text and names locks, rewrites and unsafe order. Add `--wrapped` if your tool runs each file in a transaction. "Clear" means that no rule matched, not that there is no risk.
- Run the migration on a copy with production row counts. Note `pg_relation_filenode('t')` before and after. A new number means a rewrite.
- Lock test: hold `BEGIN; SELECT count(*) FROM t;` open in one session, run the migration in a second, time a plain `SELECT` and a one-row write in a third, on each table it touches. It fails if one waits longer than the lock timeout.
- After the run, both queries must return no rows:
  ```sql
  SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
  SELECT conrelid::regclass, conname FROM pg_constraint WHERE NOT convalidated;
  ```
- During the run: `SELECT pid, pg_blocking_pids(pid), query FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0;`
- Write down the undo step. A dropped column or a narrowed type has none except a backup.
