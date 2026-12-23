// Plans written by hand, for cases and versions that the test server does not give. No database needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from './helpers/run.mjs';
import { parsePlan, readPlan } from '../skills/vibe-performance/scripts/explain-read.mjs';

const node = (type, time, loops, rows, extra = {}, ...Plans) => ({
  'Node Type': type,
  'Actual Total Time': time,
  'Actual Loops': loops,
  'Actual Rows': rows,
  'Plan Rows': rows,
  ...extra,
  ...(Plans.length ? { Plans } : {}),
});
const read = (Plan, extra = {}) => readPlan({ Plan, 'Planning Time': 1, 'Execution Time': Plan['Actual Total Time'], ...extra });
const own = (r, name) => r.top.find((n) => n.node.startsWith(name)).own;

test('nested loop: the inner time is multiplied by its loops', () => {
  const r = read(
    node(
      'Nested Loop',
      1100,
      1,
      1000,
      {},
      node('Seq Scan', 50, 1, 1000, { 'Parent Relationship': 'Outer' }),
      node('Index Scan', 1, 1000, 1, { 'Parent Relationship': 'Inner' }),
    ),
  );
  assert.equal(own(r, 'Index Scan'), 1000);
  assert.equal(own(r, 'Nested Loop'), 50);
  assert.equal(r.repeated[0].loops, 1000);
});

test('times are rounded per loop, so a million loops can hide or add half a second', () => {
  const r = read(node('Nested Loop', 2000, 1, 1, {}, node('Index Scan', 0.001, 1_000_000, 1, { 'Parent Relationship': 'Inner' })));
  assert.equal(r.top.find((n) => n.node === 'Index Scan').rounding, 500);
});

test('below Gather the sum is divided by the processes, also for repeated scans', () => {
  const r = read(
    node(
      'Gather',
      110,
      1,
      3,
      { 'Workers Planned': 2, 'Workers Launched': 2 },
      node('Nested Loop', 100, 3, 1, {}, node('Seq Scan', 40, 3, 10), node('Index Scan', 2, 30, 1, { 'Parent Relationship': 'Inner' })),
    ),
  );
  assert.equal(own(r, 'Gather'), 10);
  assert.equal(own(r, 'Seq Scan'), 40);
  assert.equal(own(r, 'Index Scan'), 20);
  assert.equal(own(r, 'Nested Loop'), 40);
});

test('InitPlan of PostgreSQL 16 and older: "$1" is not "$10"', () => {
  const r = read(
    node(
      'Limit',
      100,
      1,
      1,
      {},
      node('Aggregate', 60, 1, 1, { 'Parent Relationship': 'InitPlan', 'Subplan Name': 'InitPlan 1 (returns $1)' }),
      node('Seq Scan', 95, 1, 1, { Filter: '(a > $1)' }),
      node('Index Scan', 1, 1, 1, { Filter: '(a > $10)' }),
    ),
  );
  assert.equal(own(r, 'Seq Scan'), 35);
  assert.equal(own(r, 'Index Scan'), 1);
  assert.equal(own(r, 'Limit'), 4);
});

test('texts and long numbers in a condition are not shown', () => {
  const Filter = "((phone = '+100 200') AND (tax_id = 412345678) AND (kind = 3))";
  const out = JSON.stringify(read({ ...node('Seq Scan', 95, 1, 1, { Filter }), 'Rows Removed by Filter': 9000 }));
  assert.match(out, /kind = 3/);
  assert.doesNotMatch(out, /100 200|412345678/);
});

test('estimates: BitmapAnd and nodes that never ran are not wrong estimates', () => {
  const never = { ...node('Seq Scan', 0, 0, 0), 'Plan Rows': 5000 },
    bitmap = { ...node('BitmapAnd', 1, 1, 0), 'Plan Rows': 5000 };
  assert.deepEqual(read(node('Append', 5, 1, 5, {}, never, bitmap)).estimates, []);
  const wrong = { ...node('Seq Scan', 4, 1, 5000), 'Plan Rows': 5 };
  const r = read({ ...node('Hash Join', 5, 1, 5000, {}, wrong), 'Plan Rows': 5 });
  assert.deepEqual(
    r.estimates.map((e) => [e.node, e.first]),
    [
      ['Seq Scan', true],
      ['Hash Join', false],
    ],
  );
});

test('a sort that spills only in the workers is found', () => {
  const sort = node('Sort', 50, 3, 10, {
    'Sort Method': 'quicksort',
    'Sort Space Used': 30,
    'Sort Space Type': 'Memory',
    Workers: [
      { 'Sort Space Used': 1000, 'Sort Space Type': 'Disk' },
      { 'Sort Space Used': 2000, 'Sort Space Type': 'Disk' },
    ],
  });
  assert.match(read(sort).spills[0].why, /3\.1 MB on disk/);
  assert.deepEqual(read({ ...sort, Workers: [] }).spills, []);
});

test('time that no node explains is named, with JIT as the likely cause when it was on', async () => {
  const plan = [{ Plan: node('Seq Scan', 600, 1, 5), 'Planning Time': 1, 'Execution Time': 1000, JIT: { Timing: { Total: 300 } } }];
  const cli = await run('explain-read.mjs', ['-'], { input: JSON.stringify(plan) });
  assert.match(cli.stdout, /JIT compiling: 300 ms, 30% of the run/);
  assert.match(cli.stdout, /400 ms in no node \(JIT was on/);
  const calm = await run('explain-read.mjs', ['-'], { input: JSON.stringify([{ ...plan[0], 'Execution Time': 601, JIT: undefined }]) });
  assert.doesNotMatch(calm.stdout, /Time outside|JIT/);
});

test('input: psql frame, auto_explain object, and clear errors', () => {
  const framed =
    '          QUERY PLAN\n-----------------\n [              +\n   {            +\n     "Plan": {"Node Type": "Result", "Actual Loops": 1}+\n   }            +\n ]\n(1 row)\n';
  assert.equal(parsePlan(framed).Plan['Node Type'], 'Result');
  assert.equal(parsePlan('{"Query Text": "x", "Plan": {"Node Type": "Result", "Actual Loops": 1}}').Plan['Node Type'], 'Result');
  assert.throws(() => parsePlan('Seq Scan on orders  (cost=0.00..1.00)'), /FORMAT JSON/);
  assert.throws(() => parsePlan('[{"Plan": {"Node Type": "Result"}}]'), /estimates only/);
});
