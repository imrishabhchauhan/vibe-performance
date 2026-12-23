import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { parsePlan, readPlan } from '../skills/vibe-performance/scripts/explain-read.mjs';
import { startPostgres } from './helpers/postgres.mjs';
import { run, scripts } from './helpers/run.mjs';

const pg = await startPostgres(),
  skip = pg.reason ?? false;
// In CI a missing database must fail: skipped tests would look like passed ones.
if (skip && process.env.CI) throw new Error(skip);
if (skip) console.log(`skipped: ${skip}`);
after(() => pg.stop?.());
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

if (!skip) {
  pg.sql('postgres', 'CREATE DATABASE clean; CREATE DATABASE bad;');
  pg.sql(
    'clean',
    `CREATE TABLE parent (id int PRIMARY KEY); CREATE TABLE child (id int PRIMARY KEY, parent_id int REFERENCES parent, kind text);
    CREATE INDEX child_parent ON child (parent_id); CREATE INDEX child_kind ON child (kind, parent_id); INSERT INTO parent SELECT generate_series(1, 100);
    CREATE UNIQUE INDEX one_kind ON parent (id, (id + 1)); CREATE TABLE codes (code text); CREATE UNIQUE INDEX code_once ON codes (code);
    CREATE UNIQUE INDEX code_once_with_null ON codes (code) NULLS NOT DISTINCT;`,
  );
  pg.sql(
    'bad',
    `
    CREATE TABLE customers (id int PRIMARY KEY, name text);
    INSERT INTO customers SELECT g, 'c' || g FROM generate_series(1, 5000) g;
    CREATE TABLE orders (id int PRIMARY KEY, customer_id int REFERENCES customers ON DELETE CASCADE, status text, total int, note text);
    INSERT INTO orders SELECT g, 1 + g % 5000, CASE WHEN g % 1000 = 0 THEN 'open' ELSE 'done' END, g % 500, repeat('x', 40) FROM generate_series(1, 200000) g;
    CREATE TABLE places (a int, b int, PRIMARY KEY (a, b));
    CREATE TABLE visits (a int, b int, paid int, CONSTRAINT visits_place FOREIGN KEY (a, b) REFERENCES places);
    CREATE INDEX visits_include ON visits (a) INCLUDE (b); CREATE INDEX visits_paid ON visits (a, b) WHERE paid IS NOT NULL;
    CREATE TABLE pairs (a int, b int); INSERT INTO pairs SELECT g % 100, g % 100 FROM generate_series(1, 100000) g;
    CREATE TABLE accounts (id int PRIMARY KEY, email text UNIQUE, seen int); INSERT INTO accounts SELECT g, 'e' || g, 0 FROM generate_series(1, 5000) g;
    VACUUM ANALYZE;`,
  );
}
const explain = (query, before = 'SET max_parallel_workers_per_gather = 0;') =>
  pg.sql('bad', `${before} EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`);
const plan = (query, before) => readPlan(parsePlan(explain(query, before)));

test('explain: a subplan per row, loops counted, rows thrown away', { skip }, () => {
  const r = plan(
    'SELECT c.id, (SELECT count(*) FROM orders o WHERE o.customer_id = c.id AND o.total >= 0) FROM customers c WHERE c.id <= 150',
  );
  assert.match(r.top[0].node, /Seq Scan on orders/);
  assert.equal(r.top[0].loops, 150);
  assert.equal(r.top[0].rows, 150 * 40, 'rows of all loops, not of one');
  assert.ok(r.top[0].share > 0.75 && r.top[0].share <= 1.01, `share ${r.top[0].share}`);
  assert.deepEqual([r.repeated.length, r.repeated[0].subplan, r.repeated[0].loops], [1, true, 150]);
  assert.equal(r.removed[0].removed, 150 * (200000 - 40));
  const join = plan('SELECT c.id, count(*) FROM customers c JOIN orders o ON o.customer_id = c.id WHERE c.id <= 150 GROUP BY c.id');
  assert.equal(join.repeated.length, 0);
});

test('explain: own times add up to the whole, also with CTEs and InitPlans', { skip }, () => {
  const r = plan(`WITH x AS MATERIALIZED (SELECT customer_id, sum(total) s FROM orders GROUP BY 1)
    SELECT * FROM customers c JOIN x ON x.customer_id = c.id WHERE s > (SELECT avg(total) FROM orders)`);
  const sum = r.top.reduce((total, n) => total + n.own, 0);
  assert.ok(Math.abs(sum + r.outside - r.execution) < 0.02 * r.execution, `${sum} + ${r.outside} of ${r.execution}`);
  assert.ok(r.top.find((n) => n.node.startsWith('CTE Scan')).share < 0.3, 'the CTE scan is not blamed for the aggregate below it');
});

test('explain: parallel time is per process, not the sum', { skip }, () => {
  const r = plan(
    "SELECT count(*) FROM orders WHERE note LIKE '%zz%'",
    'SET parallel_setup_cost = 0; SET parallel_tuple_cost = 0; SET min_parallel_table_scan_size = 0;',
  );
  assert.equal(r.parallel.length, 1);
  assert.ok(r.parallel[0].launched >= 1);
  const scan = r.top.find((n) => /Parallel Seq Scan/.test(n.node));
  assert.equal(scan.processes, scan.loops);
  assert.ok(r.top.reduce((total, n) => total + n.own, 0) <= r.execution * 1.02);
  assert.equal(r.removed[0].removed >= 199_990, true);
});

test('explain: disk spills of sort, hash join and hash aggregate; none with enough memory', { skip }, () => {
  const small = "SET max_parallel_workers_per_gather = 0; SET work_mem = '64kB'; SET hash_mem_multiplier = 1;",
    large = "SET max_parallel_workers_per_gather = 0; SET work_mem = '256MB';";
  const sort = 'SELECT * FROM orders ORDER BY note, total',
    join = 'SELECT count(o.note) FROM orders o JOIN orders p ON p.id = o.id + 0',
    group = 'SELECT id, count(*) FROM orders GROUP BY id + 0, id';
  assert.match(plan(sort, small).spills[0].why, /sort used .* on disk/);
  assert.match(
    plan(join, `${small} SET enable_mergejoin = off; SET enable_nestloop = off;`)
      .spills.map((s) => s.why)
      .join(),
    /hash split into \d+ batches/,
  );
  assert.match(
    plan(group, `${small} SET enable_sort = off; SET enable_indexscan = off;`)
      .spills.map((s) => s.why)
      .join(),
    /hash aggregate used .* on disk/,
  );
  for (const query of [sort, join, group]) assert.deepEqual(plan(query, large).spills, []);
});

test('explain: wrong estimates are found, an early stop at LIMIT is not one', { skip }, () => {
  const r = plan('SELECT * FROM pairs p JOIN customers c ON c.id = p.a WHERE p.a = 1 AND p.b = 1 AND p.a + p.b = 2');
  assert.ok(r.estimates.find((e) => /pairs/.test(e.node)).first);
  assert.ok(r.estimates.find((e) => /pairs/.test(e.node)).factor >= 10);
  assert.deepEqual(plan('SELECT * FROM orders WHERE total >= 0 LIMIT 5').estimates, []);
  assert.deepEqual(plan('SELECT * FROM orders WHERE total = 3').estimates, []);
});

test('explain: time outside the plan (foreign key trigger) and the command line', { skip }, async () => {
  const text = explain('DELETE FROM customers WHERE id <= 20; ROLLBACK;', 'BEGIN;'),
    r = readPlan(parsePlan(text));
  assert.equal(r.triggers[0].calls, 20);
  assert.ok(r.triggers[0].time > 0.5 * r.execution);
  const cli = await run('explain-read.mjs', ['-'], { input: text });
  assert.equal(cli.code, 0, cli.all);
  assert.match(cli.stdout, /trigger foreign key or constraint orders_customer_id_fkey on customers: 20 calls/);
  const framed = pg.psql('bad', ['-c', "EXPLAIN (ANALYZE, FORMAT JSON) SELECT * FROM customers WHERE name = 'secret name'"]).stdout;
  const out = await run('explain-read.mjs', ['-'], { input: framed });
  assert.match(out.stdout, /execution/);
  assert.doesNotMatch(out.stdout, /secret name/);
  const noAnalyze = await run('explain-read.mjs', ['-'], { input: pg.sql('bad', 'EXPLAIN (FORMAT JSON) SELECT 1') });
  assert.equal(noAnalyze.code, 2);
  assert.match(noAnalyze.stderr, /estimates only/);
});

const health = (db, args = [], options) => {
  const r = pg.psql(db, [...args, '-f', `${scripts}pg-health.sql`], options),
    parts = {};
  for (const part of r.stdout.split(/^== /m).slice(1)) {
    const [head, ...lines] = part.split(/\r?\n/);
    parts[head.split('.')[0]] = lines
      .slice(2)
      .filter((l) => l.includes('|') || /^\s\S/.test(l))
      .join('\n');
  }
  return { parts, stderr: r.stderr, all: r.stdout };
};

test('health: a clean database without pg_stat_statements gives no error and no finding', { skip }, () => {
  const { parts, stderr, all } = health('clean');
  assert.equal(stderr, '');
  assert.match(all, /pg_stat_statements is not installed/);
  for (const n of [2, 3, 4, 5, 6, 7, 9]) assert.equal(parts[n], '', `part ${n}`);
  assert.match(parts[10], /lock_timeout/);
  assert.match(parts[10], /idle_in_transaction_session_timeout/);
});

test('health: each planted problem is found', { skip }, async () => {
  pg.sql(
    'bad',
    `
    CREATE INDEX orders_status ON orders (status); CREATE INDEX orders_status_again ON orders (status); CREATE INDEX orders_status_total ON orders (status, total);
    CREATE INDEX accounts_email ON accounts (email); CREATE INDEX accounts_seen ON accounts (seen);
    UPDATE accounts SET seen = seen + 1; UPDATE accounts SET seen = seen + 1;`,
  );
  pg.psql('bad', ['-c', 'CREATE UNIQUE INDEX CONCURRENTLY pairs_broken ON pairs (a)']);
  pg.sql(
    'postgres',
    "ALTER ROLE tester IN DATABASE bad SET work_mem = '5MB'; ALTER ROLE tester IN DATABASE bad SET statement_timeout = '45s';",
  );
  if (pg.preload)
    pg.sql(
      'bad',
      `CREATE SCHEMA tools; CREATE EXTENSION pg_stat_statements SCHEMA tools; SELECT tools.pg_stat_statements_reset(); SELECT count(*) FROM orders a, generate_series(1, 5) WHERE a.note = 'private words';`,
    );
  const holder = pg.session('bad'),
    waiter = pg.session('bad');
  try {
    holder.write("BEGIN; UPDATE customers SET name = 'private words' WHERE id = 1 AND 412345678 > 0 AND $a$dollar words$a$ <> '';");
    const until = async (state) => {
      for (let i = 0; i < 60 && !pg.sql('bad', `SELECT 1 FROM pg_stat_activity WHERE ${state}`).includes('1'); i += 1) await wait(250);
    };
    await until("state = 'idle in transaction'");
    // Longer than the 1,024 bytes the server keeps, so the closing quote is missing.
    waiter.write(`UPDATE customers SET name = '${'other words '.repeat(120)}' WHERE id = 1;`);
    await until("wait_event_type = 'Lock'");
    await wait(1100); // older than min_age
    const { parts, stderr, all } = health('bad', ['-v', 'min_age=1']);
    assert.equal(stderr, '');
    if (pg.preload) assert.match(parts[1], /generate_series\(\$1, \$2\)/);
    assert.match(parts[2], /pairs_broken/);
    assert.match(parts[3], /orders_status_total/);
    assert.doesNotMatch(parts[3], /_pkey|email_key/, 'unique indexes do a job without scans');
    assert.match(parts[4], /orders_status_again .* orders_status .*same columns/);
    assert.match(parts[4], /orders_status .* orders_status_total .*first columns/);
    assert.match(parts[4], /accounts_email .* accounts_email_key/);
    assert.doesNotMatch(parts[4], /^\s*\w+\s+\| (accounts_email_key|orders_status_total)/m, 'the index to keep is not the one to drop');
    assert.match(parts[5], /orders_customer_id_fkey/);
    assert.match(parts[5], /visits_place/, 'INCLUDE columns and an index on other rows do not serve the key');
    assert.match(parts[6], /accounts .*10000 .*0\.0/);
    assert.match(parts[7], /accounts/);
    assert.match(parts[8], /idle in transaction/);
    assert.match(parts[9], /UPDATE customers SET name = '\.\.\.'/);
    assert.doesNotMatch(parts[10], /statement_timeout/, 'the role has one, and the limit of this report is not mistaken for it');
    assert.match(parts[11], /statement_timeout=45s/);
    assert.doesNotMatch(all, /private words|other words|412345678|dollar words/, 'literals are masked');
  } finally {
    holder.write('ROLLBACK;');
    await holder.close();
    await waiter.close();
  }
});

test('health: it says when the role cannot see everything, and it changes nothing', { skip }, () => {
  pg.sql('clean', 'CREATE ROLE limited LOGIN; GRANT USAGE ON SCHEMA public TO limited;');
  const r = health('clean', ['-U', 'limited']);
  assert.match(r.all, /NOTE: this role cannot see/);
  assert.equal(r.stderr, '');
  const settings = pg
    .psql('clean', ['-qAt', '-f', `${scripts}pg-health.sql`, '-c', 'SHOW statement_timeout', '-c', 'SHOW transaction_read_only'])
    .stdout.trim()
    .split(/\r?\n/)
    .slice(-2);
  assert.deepEqual(settings, ['0', 'off'], 'nothing stays set on the connection');
});

// The migration rules are claims about PostgreSQL. These check the claims on the server.
test('migration facts: what rewrites a table and what does not', { skip }, () => {
  pg.sql('clean', 'CREATE TABLE facts (id int, name varchar(10)); INSERT INTO facts SELECT g FROM generate_series(1, 10) g;');
  const rewrites = (change) => {
    const file = "SELECT pg_relation_filenode('facts')",
      before = pg.sql('clean', file);
    pg.sql('clean', `ALTER TABLE facts ${change}`);
    return pg.sql('clean', file) !== before;
  };
  for (const change of [
    'ADD a uuid DEFAULT gen_random_uuid()',
    'ADD b timestamptz DEFAULT clock_timestamp()',
    'ADD c int GENERATED ALWAYS AS IDENTITY',
    'ADD d bigserial',
    'ALTER id TYPE bigint',
    'ADD e int GENERATED ALWAYS AS (id * 2) STORED',
    'SET UNLOGGED',
  ])
    assert.equal(rewrites(change), true, change);
  for (const change of [
    'ADD f timestamptz NOT NULL DEFAULT now()',
    "ADD g text DEFAULT lower('A')",
    'ALTER name TYPE varchar(20)',
    'ALTER name TYPE text',
    'ADD CONSTRAINT k CHECK (id > 0) NOT VALID',
    'SET (fillfactor = 90)',
  ])
    assert.equal(rewrites(change), false, change);
});

test(
  'migration facts: CONCURRENTLY needs its own query, IF NOT EXISTS keeps a broken index, SET LOCAL needs a transaction',
  { skip },
  () => {
    pg.sql('clean', 'CREATE TABLE twice (v int); INSERT INTO twice VALUES (1), (1);');
    const c = (...lines) =>
      pg.psql(
        'clean',
        lines.flatMap((line) => ['-c', line]),
      );
    assert.match(c('CREATE INDEX CONCURRENTLY one ON twice (v); SELECT 1').stderr, /cannot (run|be executed)/);
    assert.equal(c('CREATE INDEX CONCURRENTLY one ON twice (v)').status, 0);
    c('CREATE UNIQUE INDEX CONCURRENTLY broken ON twice (v)');
    assert.match(c('CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS broken ON twice (v)').stderr, /already exists, skipping/);
    assert.equal(pg.sql('clean', "SELECT indisvalid FROM pg_index WHERE indexrelid = 'broken'::regclass"), 'f');
    const r = c("SET LOCAL lock_timeout = '5s'", 'SHOW lock_timeout');
    assert.match(r.stderr, /can only be used in transaction blocks/);
    assert.match(r.stdout, /\n 0\r?\n/);
    assert.match(c('ALTER TABLE twice ADD COLUMN must int NOT NULL').stderr, /contains null values/);
  },
);
