import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { checkFiles } from '../skills/vibe-performance/scripts/migration-check.mjs';
import { run } from './helpers/run.mjs';

const T = "SET lock_timeout = '5s';\n";
const rules = (sql, options) =>
  checkFiles(
    [sql].flat().map((text, i) => ({ name: `${i + 1}.sql`, sql: text })),
    options,
  )
    .findings.filter((f) => !f.accepted)
    .map((f) => f.rule);

// [rule, SQL that must be flagged with only this rule, SQL that must stay clear, options]
// prettier-ignore
const cases = [
  ['index-blocks-writes', `${T}CREATE INDEX i ON orders (total);`, 'CREATE INDEX CONCURRENTLY i ON orders (total);'],
  ['index-blocks-writes', `${T}create unique index on public.orders (total)`, 'CREATE TABLE fresh (id int, total int); CREATE INDEX i ON fresh (total);'],
  ['index-drop-blocks', `${T}DROP INDEX i;`, 'DROP INDEX CONCURRENTLY i;'],
  ['fails-in-transaction', 'BEGIN; CREATE INDEX CONCURRENTLY i ON orders (total); COMMIT;', 'CREATE INDEX CONCURRENTLY i ON orders (total);'],
  ['fails-in-transaction', 'CREATE INDEX CONCURRENTLY i ON orders (total);', `${T}REFRESH MATERIALIZED VIEW CONCURRENTLY v;`, { wrapped: true }],
  ['not-alone-in-file', 'CREATE INDEX CONCURRENTLY i ON orders (total); SELECT 1;', '-- why; because\nCREATE INDEX CONCURRENTLY i ON orders (total);'],
  ['broken-index-kept', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS i ON orders (total);', 'CREATE INDEX CONCURRENTLY i ON orders (total);'],
  ['no-lock-timeout', 'ALTER TABLE orders ADD COLUMN note text;', `${T}ALTER TABLE orders ADD COLUMN note text;`],
  ['no-lock-timeout', "SET lock_timeout = 0; ALTER TABLE orders ADD COLUMN note text;", "BEGIN; SET LOCAL lock_timeout TO '2s'; ALTER TABLE orders ADD COLUMN note text; COMMIT;"],
  ['no-lock-timeout', "BEGIN; SET LOCAL lock_timeout = '2s'; COMMIT; ALTER TABLE orders ADD COLUMN note text;", 'CREATE TABLE fresh (id int); ALTER TABLE fresh ADD COLUMN note text;'],
  ['no-lock-timeout', 'CREATE TABLE child (id int PRIMARY KEY, order_id int UNIQUE REFERENCES orders (id));', 'ALTER TABLE orders VALIDATE CONSTRAINT c;'],
  ['default-rewrites', `${T}ALTER TABLE orders ADD COLUMN key uuid DEFAULT gen_random_uuid();`, `${T}ALTER TABLE orders ADD COLUMN at timestamptz NOT NULL DEFAULT now();`],
  ['default-rewrites', `${T}ALTER TABLE orders ADD COLUMN at timestamptz DEFAULT clock_timestamp();`, `${T}ALTER TABLE orders ADD COLUMN price numeric(10,2) DEFAULT 0::numeric(10,2);`],
  ['default-rewrites', `${T}ALTER TABLE orders ADD COLUMN n bigserial;`, `${T}ALTER TABLE orders ALTER COLUMN key SET DEFAULT gen_random_uuid();`],
  ['default-rewrites', `${T}ALTER TABLE orders ADD n int GENERATED ALWAYS AS IDENTITY;`, `${T}ALTER TABLE orders ADD COLUMN kind text NOT NULL DEFAULT 'random()';`],
  ['default-unknown-function', `${T}ALTER TABLE orders ADD COLUMN code text DEFAULT new_code();`, `${T}ALTER TABLE orders ADD COLUMN code text DEFAULT lower('A');`],
  ['type-change', `${T}ALTER TABLE orders ALTER COLUMN total TYPE bigint;`, `${T}ALTER TABLE orders ADD COLUMN type bigint;`],
  ['type-change', `${T}ALTER TABLE ONLY "orders" ALTER total SET DATA TYPE bigint USING total::bigint;`, `${T}ALTER TABLE orders ALTER COLUMN total SET STATISTICS 500;`],
  ['table-rewrite', `${T}ALTER TABLE orders ADD COLUMN twice int GENERATED ALWAYS AS (total * 2) STORED;`, `${T}ALTER TABLE orders SET (fillfactor = 90);`],
  ['table-rewrite', 'VACUUM (ANALYZE, FULL) orders;', 'VACUUM (ANALYZE) orders;', { timeoutOutside: true }],
  ['constraint-scans', `${T}ALTER TABLE orders ADD CONSTRAINT positive CHECK (total > 0);`, `${T}ALTER TABLE orders ADD CONSTRAINT positive CHECK (total > 0) NOT VALID;`],
  ['constraint-scans', `${T}ALTER TABLE orders ADD COLUMN size int DEFAULT 1 CHECK (size > 0);`, `${T}ALTER TABLE orders DROP CONSTRAINT positive;`],
  ['constraint-builds-index', `${T}ALTER TABLE orders ADD CONSTRAINT one UNIQUE (total);`, `${T}ALTER TABLE orders ADD CONSTRAINT one UNIQUE USING INDEX i;`],
  ['validate-too-early', `BEGIN; ${T}ALTER TABLE orders ADD CONSTRAINT c CHECK (total > 0) NOT VALID; ALTER TABLE orders VALIDATE CONSTRAINT c; COMMIT;`, `${T}ALTER TABLE orders ADD CONSTRAINT c CHECK (total > 0) NOT VALID; ALTER TABLE orders VALIDATE CONSTRAINT c;`],
  ['not-null-scans', `${T}ALTER TABLE orders ALTER COLUMN total SET NOT NULL;`, [`${T}ALTER TABLE orders ADD CONSTRAINT c CHECK (total IS NOT NULL) NOT VALID;`, 'ALTER TABLE orders VALIDATE CONSTRAINT c;', `${T}ALTER TABLE orders ALTER COLUMN total SET NOT NULL;`]],
  ['not-null-fails', `${T}ALTER TABLE orders ADD COLUMN region text NOT NULL;`, `${T}ALTER TABLE orders ADD COLUMN region text NOT NULL DEFAULT 'eu';`],
  ['breaks-running-code', `${T}ALTER TABLE orders DROP COLUMN total;`, `${T}ALTER TABLE orders ALTER COLUMN total DROP DEFAULT;`],
  ['breaks-running-code', `${T}ALTER TABLE orders RENAME total TO amount;`, `${T}ALTER TABLE orders RENAME CONSTRAINT a TO b;`],
  ['breaks-running-code', `${T}DROP TABLE IF EXISTS orders CASCADE;`, 'CREATE TEMP TABLE t (id int); DROP TABLE t;'],
  ['update-without-batches', "UPDATE orders SET status = 'a;b' WHERE status IS NULL;", "UPDATE orders SET status = 'x' WHERE id BETWEEN 1 AND 5000;"],
  ['update-without-batches', 'DELETE FROM orders;', 'DELETE FROM orders WHERE id = 7;'],
  ['update-without-batches', "UPDATE orders SET total = 1 WHERE id IN (SELECT order_id FROM bad);", 'UPDATE orders SET total = 1 WHERE id >= 100 AND id < 200;'],
  ['foreign-key-no-index', 'CREATE TABLE fresh (id int PRIMARY KEY); CREATE TABLE child (id int PRIMARY KEY, order_id int REFERENCES fresh (id));', ['CREATE TABLE fresh (id int PRIMARY KEY); CREATE TABLE child (id int, order_id int REFERENCES fresh (id));', 'CREATE INDEX CONCURRENTLY i ON child (order_id, id);']],
  ['foreign-key-no-index', [`${T}ALTER TABLE child ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES orders (id) NOT VALID;`, 'CREATE INDEX CONCURRENTLY i ON child (a) WHERE paid IS NOT NULL;'], [`${T}ALTER TABLE child ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES orders (id) NOT VALID;`, 'CREATE INDEX CONCURRENTLY i ON child ("a") WHERE "a" IS NOT NULL;']],
  ['foreign-key-no-index', `${T}ALTER TABLE child ADD CONSTRAINT f FOREIGN KEY (a, b) REFERENCES orders (a, b) NOT VALID;`, [`${T}ALTER TABLE child ADD CONSTRAINT f FOREIGN KEY (a, b) REFERENCES orders (a, b) NOT VALID;`, 'CREATE INDEX CONCURRENTLY i ON child (b, a);']],
  ['foreign-key-no-index', [`${T}ALTER TABLE child ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES orders (id) NOT VALID;`, 'CREATE INDEX CONCURRENTLY i ON child (b, a);'], [`${T}ALTER TABLE child ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES orders (id) NOT VALID;`, 'CREATE INDEX CONCURRENTLY i ON child (a) WHERE a IS NOT NULL;']],
  ['timeout-has-no-effect', "SET LOCAL lock_timeout = '5s';", "BEGIN; SET LOCAL lock_timeout = '5s'; COMMIT;"],
  ['deletes-data', `${T}TRUNCATE orders, payments;`, 'CREATE TABLE fresh (id int); TRUNCATE fresh;'],
  ['deletes-data', 'DROP SCHEMA billing CASCADE;', 'CREATE SCHEMA billing;'],
  ['index-blocks-writes', `${T}CREATE TABLE IF NOT EXISTS orders (id int, total int); CREATE INDEX i ON orders (total);`, 'CREATE TABLE orders (id int, total int); CREATE INDEX i ON orders (total);'],
  ['breaks-running-code', 'DROP TYPE status;', 'DROP TYPE status; CREATE TYPE status AS ENUM (\'new\');'],
  ['breaks-running-code', 'DROP VIEW IF EXISTS active_users;', 'CREATE VIEW active_users AS SELECT 1;'],
  ['breaks-running-code', 'DROP FUNCTION total(int);', 'DROP FUNCTION total(int); CREATE OR REPLACE FUNCTION total(a int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;'],
  ['breaks-running-code', 'ALTER VIEW active_users RENAME TO users_active;', 'ALTER VIEW active_users SET (security_invoker = on);'],
  ['deletes-data', 'DO $$ BEGIN DROP SCHEMA old CASCADE; END $$;', 'DO $$ BEGIN CREATE SCHEMA fresh; END $$;'],
  ['deletes-data', T + "COPY notes FROM stdin;\n1\tit's\n\\.\nTRUNCATE orders;", "COPY notes FROM stdin;\n1\tit's; DROP TABLE orders;\n\\.\nSELECT 1;"],
  ['not-read', "COPY notes FROM stdin;\n1\tit's\nDROP TABLE orders;", 'COPY notes TO stdout;'],
  ['refresh-blocks-reads', 'REFRESH MATERIALIZED VIEW sales_by_day;', 'REFRESH MATERIALIZED VIEW CONCURRENTLY sales_by_day;'],
  ['not-read', '-- nothing here yet', '-- migration-check: ok not-read kept so that the numbers stay in order'],
  ['not-read', '\\i real_changes.sql\nSELECT 1;', "SELECT '\\i in a text';"],
  ['breaks-running-code', `${T}-- +goose Up\nALTER TABLE orders DROP COLUMN total;`, `${T}-- migrate:up\nALTER TABLE orders ADD COLUMN note text;\n-- migrate:down\nALTER TABLE orders DROP COLUMN note;`],
  ['dynamic-sql', "DO $$ BEGIN EXECUTE 'ALTER TABLE orders DROP COLUMN total'; END $$;", 'DO $$ BEGIN PERFORM 1; END $$;'],
];

for (const [rule, bad, good, options] of cases) {
  test(`${rule}: ${[bad].flat()[0].replace(T, '').slice(0, 60)}`, () => {
    assert.deepEqual([...new Set(rules(bad, options))], [rule]);
    assert.deepEqual(rules(good, options), []);
  });
}

test('text that only looks like SQL is ignored: comments, strings, function bodies', () => {
  assert.deepEqual(
    rules(`-- DROP TABLE orders;
    /* outer /* ALTER TABLE orders DROP COLUMN total; */ still a comment; DELETE FROM orders; */
    INSERT INTO log (text) VALUES ('it''s; DROP TABLE orders;'), (E'a\\'; DROP TABLE orders;');
    CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $body$ BEGIN UPDATE orders SET total = 1; END $body$;`),
    [],
  );
});

test('statements inside a DO block are read, with the right line', () => {
  const { findings } = checkFiles([
    {
      name: 'a.sql',
      sql: `${T}DO $$\nBEGIN\n  ALTER TABLE orders\n    ALTER COLUMN total TYPE bigint;\nEXCEPTION WHEN others THEN NULL;\nEND $$;`,
    },
  ]);
  assert.deepEqual(
    findings.map((f) => [f.rule, f.line]),
    [['type-change', 5]],
  );
  const loop = (commit) =>
    `DO $$ BEGIN LOOP UPDATE orders SET total = 1 WHERE id IN (SELECT id FROM orders WHERE total IS NULL LIMIT 1000); EXIT WHEN NOT FOUND; ${commit} END LOOP; END $$;`;
  assert.deepEqual(rules(loop('')), ['update-without-batches'], 'all batches in one transaction');
  assert.deepEqual(rules(loop('COMMIT;')), []);
});

test('several actions in one ALTER TABLE each get their own line', () => {
  const { findings } = checkFiles([
    { name: 'a.sql', sql: `${T}ALTER TABLE orders\n  ADD COLUMN a numeric(10, 2) DEFAULT random(),\n  DROP COLUMN b;` },
  ]);
  assert.deepEqual(
    findings.map((f) => [f.rule, f.line]),
    [
      ['default-rewrites', 3],
      ['breaks-running-code', 4],
    ],
  );
});

test('an "ok" comment accepts one rule for one statement only', () => {
  const sql = `${T}-- migration-check: ok type-change the table has 20 rows\nALTER TABLE plans ALTER COLUMN price TYPE bigint;\nALTER TABLE orders ALTER COLUMN total TYPE bigint;`;
  assert.deepEqual(rules(sql), ['type-change']);
  assert.deepEqual(rules(sql.replace('ok type-change', 'ok other-rule')), ['type-change', 'type-change']);
});

test('command line: words, exit codes, folders in order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrations-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, '001_good.sql'), 'CREATE TABLE a (id int PRIMARY KEY);');
  const good = await run('migration-check.mjs', [dir]);
  assert.equal(good.code, 0);
  assert.match(good.stdout, /^clear .*001_good\.sql/);
  fs.writeFileSync(path.join(dir, '002_bad.SQL'), 'DROP TABLE orders;');
  const bad = await run('migration-check.mjs', [dir]);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /^check .*002_bad\.SQL:1 {2}breaks-running-code/m);
  assert.doesNotMatch(good.stdout + bad.stdout, /\bsafe\b/i);
  assert.equal((await run('migration-check.mjs', [path.join(dir, 'none.sql')])).code, 2);
  assert.equal((await run('migration-check.mjs', [])).code, 2);
});
