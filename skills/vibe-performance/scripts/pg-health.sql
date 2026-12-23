-- PostgreSQL health report. Read-only. PostgreSQL 13 or later, run with psql:
--   psql -X -f pg-health.sql
--   psql -X -v min_age=10 -f pg-health.sql     (sessions older than 10 seconds, default 60)
-- Give the connection in PGHOST, PGPORT, PGUSER, PGDATABASE, PGSSLMODE and PGPASSWORD (or a pgpass file). An address with
-- a password on the command line can be read in the process list. With nothing set, psql opens a local database, so check
-- the database name in the first table.
-- Every part is its own read-only transaction with a 15 s limit, so one refused part does not stop the rest and
-- nothing stays set on a pooled connection. In statements, texts and long numbers are masked; comments are
-- not. No rows in a part = nothing found.
\set QUIET on
\set ON_ERROR_STOP off
\pset pager off
\pset null '-'
\pset footer off
\if :{?min_age} \else \set min_age 60 \endif
\set start 'BEGIN READ ONLY; SET LOCAL statement_timeout = ''15s''; SET LOCAL lock_timeout = ''2s'';'
\set stop 'COMMIT;'
\set mask 'left(regexp_replace(regexp_replace(regexp_replace(regexp_replace(query, ''\\$[A-Za-z_]*\\$.*'', ''$...''), ''''''([^'''']|'''''''')*(''''|$)'', ''''''...'''''', ''g''), ''\\d{5,}'', ''N'', ''g''), ''\\s+'', '' '', ''g''), 110)'

:start
SELECT pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS sees_all, count(e.oid) > 0 AS has_pgss, coalesce(max(n.nspname), '') AS pgss_schema,
       coalesce(bool_or(EXISTS (SELECT 1 FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
                                WHERE c.relnamespace = n.oid AND c.relname = 'pg_stat_statements' AND a.attname = 'total_exec_time')), false) AS pgss_new
FROM (SELECT 1) AS one LEFT JOIN pg_extension e ON e.extname = 'pg_stat_statements' LEFT JOIN pg_namespace n ON n.oid = e.extnamespace
\gset
SELECT current_database() AS database, current_setting('server_version') AS version, pg_size_pretty(pg_database_size(current_database())) AS size,
       coalesce(stats_reset::timestamp(0)::text, 'never reset') AS counters_since, pg_is_in_recovery() AS is_replica
FROM pg_stat_database WHERE datname = current_database();
:stop
\if :sees_all \else
\echo 'NOTE: this role cannot see the statements of other roles. Empty lists below do not mean healthy. Use a role with pg_read_all_stats.'
\endif

\echo
\echo '== 1. Statements with the largest total time =='
\if :has_pgss
\if :pgss_new
:start
SELECT round((100 * total_exec_time / nullif(sum(total_exec_time) OVER (), 0))::numeric, 1) AS pct, round(total_exec_time::numeric) AS total_ms, calls,
       round(mean_exec_time::numeric, 2) AS mean_ms, round(max_exec_time::numeric) AS max_ms, round(rows::numeric / nullif(calls, 0), 2) AS rows_per_call,
       pg_size_pretty(shared_blks_read * current_setting('block_size')::bigint) AS read, :mask AS statement
FROM :"pgss_schema".pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY total_exec_time DESC LIMIT 15;
:stop
\else
\echo 'pg_stat_statements is an old version here. Its owner can run: ALTER EXTENSION pg_stat_statements UPDATE'
\endif
\else
\echo 'pg_stat_statements is not installed in this database, so there is no statement ranking.'
\endif

\echo
\echo '== 2. INVALID indexes (left by a failed CONCURRENTLY build: not used by queries, still slow down writes) =='
:start
SELECT i.indrelid::regclass AS table, i.indexrelid::regclass AS index, pg_size_pretty(pg_relation_size(i.indexrelid)) AS size,
       EXISTS (SELECT 1 FROM pg_stat_progress_create_index p WHERE p.index_relid = i.indexrelid) AS still_building
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
WHERE NOT i.indisvalid OR NOT i.indisready ORDER BY pg_relation_size(i.indexrelid) DESC;
:stop

\echo
\echo '== 3. Unused indexes over 1 MB (since the counters above; replicas count apart, check them too) =='
:start
SELECT s.relid::regclass AS table, s.indexrelid::regclass AS index, pg_size_pretty(pg_relation_size(s.indexrelid)) AS size,
       t.n_tup_ins + t.n_tup_upd + t.n_tup_del AS table_writes,
       EXISTS (SELECT 1 FROM pg_constraint f WHERE f.contype = 'f' AND f.conrelid = i.indrelid AND f.conkey[1] = i.indkey[0]) AS serves_foreign_key
FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid JOIN pg_stat_user_tables t ON t.relid = s.relid
WHERE s.idx_scan = 0 AND i.indisvalid AND NOT i.indisunique AND NOT i.indisexclusion AND NOT i.indisreplident AND pg_relation_size(s.indexrelid) > 1048576
ORDER BY pg_relation_size(s.indexrelid) DESC LIMIT 20;
:stop

\echo
\echo '== 4. Possible duplicate indexes (the second can do the work of the first; check both before you drop one) =='
:start
WITH x AS (
  SELECT i.*, c.relam, i.indkey::int2[] AS cols, (i.indkey::int2[])[0:i.indnkeyatts - 1] AS keys, (i.indclass::oid[])[0:i.indnkeyatts - 1] AS classes,
         (i.indcollation::oid[])[0:i.indnkeyatts - 1] AS colls, (i.indoption::int2[])[0:i.indnkeyatts - 1] AS opts,
         coalesce(pg_get_expr(i.indexprs, i.indrelid), '') AS exprs, coalesce(pg_get_expr(i.indpred, i.indrelid), '') AS pred,
         EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid AND k.contype IN ('p', 'u', 'x')) AS in_constraint,
         coalesce(to_jsonb(i) ->> 'indnullsnotdistinct', 'false') AS nulls_equal -- version 15 or later
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE i.indisvalid AND c.relkind = 'i' AND n.nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema')
)
SELECT a.indrelid::regclass AS table, a.indexrelid::regclass AS extra_index, pg_size_pretty(pg_relation_size(a.indexrelid)) AS size,
       b.indexrelid::regclass AS same_work_as, CASE WHEN a.cols = b.cols THEN 'same columns' ELSE 'first columns of a longer index' END AS why
FROM x a JOIN x b ON a.indrelid = b.indrelid AND a.indexrelid <> b.indexrelid AND a.relam = b.relam AND a.pred = b.pred
WHERE NOT a.in_constraint AND NOT a.indisreplident AND (NOT a.indisunique OR (b.indisunique AND a.cols = b.cols AND a.nulls_equal = b.nulls_equal))
  AND ((a.cols = b.cols AND a.keys = b.keys AND a.exprs = b.exprs AND a.classes = b.classes AND a.colls = b.colls AND a.opts = b.opts
        AND (b.in_constraint OR (b.indisunique AND NOT a.indisunique) OR (a.indisunique = b.indisunique AND a.indexrelid > b.indexrelid)))
    OR (a.relam = (SELECT oid FROM pg_am WHERE amname = 'btree') AND a.exprs = '' AND b.exprs = '' AND a.indnatts = a.indnkeyatts AND a.indnkeyatts < b.indnkeyatts
        AND a.keys = b.keys[1:a.indnkeyatts] AND a.classes = b.classes[1:a.indnkeyatts] AND a.colls = b.colls[1:a.indnkeyatts] AND a.opts = b.opts[1:a.indnkeyatts]))
ORDER BY pg_relation_size(a.indexrelid) DESC LIMIT 20;
:stop

\echo
\echo '== 5. Foreign keys without an index (deleting or changing a parent row then reads the whole child table) =='
:start
SELECT k.conrelid::regclass AS child_table, k.conname AS foreign_key,
       (SELECT string_agg(a.attname, ', ' ORDER BY u.n) FROM unnest(k.conkey) WITH ORDINALITY u(att, n) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.att) AS columns,
       pg_size_pretty(pg_table_size(k.conrelid)) AS child_size, k.confrelid::regclass AS parent_table,
       pg_stat_get_tuples_deleted(k.confrelid) AS parent_deletes
FROM pg_constraint k
WHERE k.contype = 'f' AND k.conparentid = 0
  AND NOT EXISTS (
    SELECT 1 FROM pg_index i WHERE i.indrelid = k.conrelid AND i.indisvalid
      AND i.indnkeyatts >= cardinality(k.conkey) -- columns after INCLUDE do not count
      AND (i.indpred IS NULL OR pg_get_expr(i.indpred, i.indrelid) IN (
        SELECT format('(%I IS NOT NULL)', a.attname) FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)))
      AND (i.indkey::int2[])[0:cardinality(k.conkey) - 1] @> k.conkey)
ORDER BY pg_table_size(k.conrelid) DESC LIMIT 20;
:stop

\echo
\echo '== 6. Updates that also rewrite every index (low hot_pct: an index on a column that changes often, or full pages) =='
:start
SELECT relid::regclass AS table, n_tup_upd AS updates, round(100.0 * n_tup_hot_upd / n_tup_upd, 1) AS hot_pct,
       (SELECT count(*) FROM pg_index i WHERE i.indrelid = relid) AS indexes,
       coalesce((SELECT option_value FROM pg_class c, pg_options_to_table(c.reloptions) WHERE c.oid = relid AND option_name = 'fillfactor'), '100') AS fillfactor
FROM pg_stat_user_tables WHERE n_tup_upd >= 1000 ORDER BY n_tup_upd - n_tup_hot_upd DESC LIMIT 10;
:stop

\echo
\echo '== 7. Dead rows (over 1,000 and over 10 percent of the table) =='
:start
SELECT relid::regclass AS table, n_live_tup AS live, n_dead_tup AS dead, round(100.0 * n_dead_tup / (n_live_tup + n_dead_tup), 1) AS dead_pct,
       last_autovacuum::timestamp(0) AS last_autovacuum, last_autoanalyze::timestamp(0) AS last_autoanalyze, n_mod_since_analyze AS changed_since_analyze
FROM pg_stat_user_tables WHERE n_dead_tup > 1000 AND n_dead_tup > 0.1 * (n_live_tup + n_dead_tup) ORDER BY n_dead_tup DESC LIMIT 10;
:stop

\echo
\echo '== 8. Long and idle transactions (they hold locks and stop VACUUM from cleaning) =='
:start
SELECT pid, usename AS role, application_name AS app, state, date_trunc('second', clock_timestamp() - xact_start) AS transaction_age,
       date_trunc('second', clock_timestamp() - state_change) AS in_this_state, concat_ws(': ', wait_event_type, wait_event) AS waits_for, :mask AS last_statement
FROM pg_stat_activity
WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid() AND clock_timestamp() - xact_start > make_interval(secs => :min_age)
ORDER BY xact_start LIMIT 20;
SELECT gid AS prepared_transaction, prepared::timestamp(0) AS since, owner FROM pg_prepared_xacts WHERE database = current_database() ORDER BY prepared LIMIT 10;
:stop

\echo
\echo '== 9. Blocked sessions and who blocks them =='
:start
SELECT w.pid AS blocked, date_trunc('second', clock_timestamp() - coalesce((to_jsonb(l) ->> 'waitstart')::timestamptz, w.query_start)) AS waiting, l.mode AS wants, l.relation::regclass AS on_table, b.pid AS blocked_by,
       b.state AS blocker_state, date_trunc('second', clock_timestamp() - b.xact_start) AS blocker_age,
       (SELECT :mask FROM pg_stat_activity WHERE pid = w.pid) AS blocked_statement, (SELECT :mask FROM pg_stat_activity WHERE pid = b.pid) AS blocker_last_statement
FROM pg_stat_activity w CROSS JOIN LATERAL unnest(pg_blocking_pids(w.pid)) AS by(pid)
LEFT JOIN pg_stat_activity b ON b.pid = by.pid LEFT JOIN pg_locks l ON l.pid = w.pid AND NOT l.granted
WHERE w.datname = current_database() AND w.wait_event_type = 'Lock' ORDER BY w.query_start LIMIT 20;
:stop

\echo
\echo '== 10. Settings worth a look (session start values; section 11 lists roles and databases that differ) =='
:start
SELECT s.name, s.reset_val || coalesce(' ' || s.unit, '') AS value, w.why
FROM (VALUES
  ('statement_timeout', '0', 'off: one bad query can run forever'),
  ('lock_timeout', '0', 'off: normal for the server, but set it in each migration'),
  ('idle_in_transaction_session_timeout', '0', 'off: a forgotten transaction keeps its locks'),
  ('transaction_timeout', '0', 'off: no limit for a whole transaction (version 17 or later)'),
  ('track_io_timing', 'off', 'off: plans and statistics show no read times'),
  ('log_lock_waits', 'off', 'off: long lock waits are not in the log'),
  ('autovacuum', 'off', 'off: dead rows are never cleaned'),
  ('fsync', 'off', 'off: a crash can destroy the database'),
  ('full_page_writes', 'off', 'off: a crash can destroy pages')) AS w(name, bad, why)
JOIN pg_settings s ON s.name = w.name AND s.reset_val = w.bad;
:stop
\echo
\echo '== 11. Settings per role or database =='
:start
SELECT coalesce(r.rolname, 'all roles') AS role, coalesce(d.datname, 'all databases') AS database, setting
FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole LEFT JOIN pg_database d ON d.oid = s.setdatabase, unnest(s.setconfig) AS setting
WHERE setting ~ '^(statement_timeout|lock_timeout|idle_|transaction_timeout|work_mem|autovacuum)' AND (d.datname IS NULL OR d.datname = current_database()) ORDER BY 1, 2, 3;
:stop

\echo
\echo '== 12. Cache =='
:start
SELECT round(100.0 * blks_hit / nullif(blks_hit + blks_read, 0), 2) AS hit_pct, pg_size_pretty(blks_read * current_setting('block_size')::bigint) AS read_outside_the_cache,
       current_setting('shared_buffers') AS shared_buffers
FROM pg_stat_database WHERE datname = current_database();
:stop
\echo 'hit_pct counts only the shared_buffers of PostgreSQL. A "read" can still come from the memory of the operating system, and a query that'
\echo 'reads a million cached pages has a perfect hit_pct and is slow. Use it to notice a change, not as a goal.'
