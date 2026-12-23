#!/usr/bin/env node
// Reads a PostgreSQL plan and prints what matters. The numbers that are easy to misread:
//   "Actual Total Time" and "Actual Rows" are averages per loop, so they are multiplied by "Actual Loops".
//   Below a Gather the loops are spread over processes, so the sum is divided by the number of processes.
//   The time of a CTE or InitPlan is inside the node that reads it, not inside the node it is listed under.
import { kb, ms, print, readText, runMain, table, usageError } from './lib.mjs';

const USAGE = `Usage: node explain-read.mjs plan.json [--top N] [--json]      (or "-" to read from standard input)
Make the plan with:  EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) <query>
  psql -XqAt -f query.sql > plan.json
ANALYZE runs the query for real: put a write inside BEGIN ... ROLLBACK.
Exit code: 0 read, 2 not a plan with real times.`;

/** Accepts plain JSON, psql's framed output and auto_explain's object. */
export function parsePlan(text) {
  const cleaned = text.replace(/[ \t]*\+[ \t]*(?=\r?\n|$)/g, '');
  const start = cleaned.search(/[[{]/),
    end = Math.max(cleaned.lastIndexOf(']'), cleaned.lastIndexOf('}'));
  let parsed;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    throw new Error('not valid JSON. Use FORMAT JSON, and psql -XqAt for clean output');
  }
  const statement = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!statement?.Plan) throw new Error('no "Plan" in this JSON');
  if (statement.Plan['Actual Loops'] == null) throw new Error('this plan has estimates only. Run EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)');
  return statement;
}

// Literals in conditions can be personal data, so they are not printed.
const condition = (node) =>
  (node.Filter ?? node['Join Filter'] ?? node['Index Cond'] ?? node['Hash Cond'] ?? node['Recheck Cond'] ?? '')
    .replace(/'(?:[^']|'')*'/g, "'...'")
    .replace(/\b\d{5,}\b/g, 'N')
    .slice(0, 140);

function label(node) {
  const relation = node['Relation Name'] ?? node['CTE Name'] ?? node['Function Name'] ?? '';
  const alias = node.Alias && node.Alias !== relation ? ` ${node.Alias}` : '';
  const join = node['Join Type'] && node['Join Type'] !== 'Inner' ? ` ${node['Join Type']}` : '';
  return (
    `${node['Parallel Aware'] ? 'Parallel ' : ''}${node['Partial Mode'] && node['Partial Mode'] !== 'Simple' ? `${node['Partial Mode']} ` : ''}${node['Node Type']}${join}` +
    `${relation ? ` on ${relation}${alias}` : ''}${node['Index Name'] ? ` using ${node['Index Name']}` : ''}`
  );
}

const BLOCK = 8192;
const EARLY_STOP_ENDS_AT = /^(Sort|Aggregate|Hash|Materialize|WindowAgg|ModifyTable|Bitmap Index Scan)$/;

function flatten(root) {
  const nodes = [];
  (function visit(raw, parent, processes, stopsEarly) {
    const loops = raw['Actual Loops'] ?? 0;
    const n = {
      raw,
      parent,
      processes,
      stopsEarly,
      loops,
      children: [],
      label: label(raw),
      depth: parent ? parent.depth + 1 : 0,
      total: ((raw['Actual Total Time'] ?? 0) * loops) / processes, // elapsed ms, all loops
      rounding: (0.0005 * loops) / processes, // times are rounded to 0.001 ms per loop
      rows: (raw['Actual Rows'] ?? 0) * loops,
      borrowed: [],
      hit: (raw['Shared Hit Blocks'] ?? 0) * BLOCK,
      read: (raw['Shared Read Blocks'] ?? 0) * BLOCK,
      temp: (raw['Temp Written Blocks'] ?? 0) * BLOCK,
    };
    nodes.push(n);
    for (const child of raw.Plans ?? []) {
      let share = processes;
      if (/^Gather/.test(raw['Node Type']) && loops) share = Math.max(1, (child['Actual Loops'] ?? 0) / loops) * processes;
      const type = raw['Node Type'],
        inner = child['Parent Relationship'] === 'Inner';
      const early =
        type === 'Limit' ||
        type === 'Merge Join' ||
        (type === 'Nested Loop' && inner && (raw['Inner Unique'] || /Semi|Anti/.test(raw['Join Type']))) ||
        (stopsEarly && !EARLY_STOP_ENDS_AT.test(type) && !(type === 'Hash Join' && inner));
      n.children.push(visit(child, n, share, early));
    }
    return n;
  })(root, null, 1, false);
  return nodes;
}

/** Takes the children's part off each node. The part of a CTE or InitPlan comes off the nodes that read it. */
function ownParts(nodes) {
  const inside = (node, ancestor) => {
    for (let p = node; p; p = p.parent) if (p === ancestor) return true;
    return false;
  };
  for (const plan of nodes.filter((n) => n.raw['Parent Relationship'] === 'InitPlan')) {
    const name = plan.raw['Subplan Name'] ?? '',
      cte = /^CTE (.+)$/.exec(name)?.[1],
      id = /^InitPlan (\S+)/.exec(name)?.[1];
    const params = [...name.matchAll(/\$\d+/g)].map((m) => m[0]); // before version 17: "InitPlan 1 (returns $0)"
    const mentions = (n) =>
      Object.entries(n.raw).some(
        ([key, value]) =>
          key !== 'Subplan Name' &&
          [value]
            .flat()
            .some(
              (text) =>
                typeof text === 'string' &&
                (params.length ? params.some((p) => new RegExp(`\\${p}(?!\\d)`).test(text)) : text.includes(`InitPlan ${id})`)),
            ),
      );
    const readers = nodes.filter((n) => n.loops && !inside(n, plan) && (cte ? n.raw['CTE Name'] === cte : mentions(n)));
    if (readers.length) plan.readers = readers.sort((a, b) => b.total - a.total);
  }
  for (const key of ['total', 'hit', 'read', 'temp']) {
    for (const plan of nodes.filter((n) => n.readers)) {
      let left = plan[key];
      for (const reader of plan.readers) {
        const part = Math.min(left, reader[key]);
        reader.borrowed.push([key, part]);
        left -= part;
      }
    }
  }
  for (const n of nodes) {
    const own = (key) =>
      Math.max(
        0,
        n[key] -
          n.children.reduce((sum, c) => sum + (c.readers ? 0 : c[key]), 0) -
          n.borrowed.reduce((sum, [k, part]) => sum + (k === key ? part : 0), 0),
      );
    n.own = { time: own('total'), hit: own('hit'), read: own('read'), temp: own('temp') };
  }
}

const sumOf = (raw, keys) => keys.reduce((sum, key) => sum + (raw[key] ?? 0), 0);

export function readPlan(statement) {
  const nodes = flatten(statement.Plan);
  ownParts(nodes);
  const root = nodes[0],
    timed = statement.Plan['Actual Total Time'] != null;
  const execution = statement['Execution Time'] ?? root.total;

  // A node below a LIMIT or a semi join stops early, so few rows there do not prove a wrong estimate. Bitmap And/Or report no rows.
  const off = nodes.filter((n) => {
    if (!n.loops || /^(BitmapAnd|BitmapOr|ModifyTable|Gather.*)$/.test(n.raw['Node Type'])) return false;
    const planned = Math.max(1, n.raw['Plan Rows'] ?? 1),
      actual = Math.max(1, n.raw['Actual Rows'] ?? 0);
    n.misses = Math.max(planned / actual, actual / planned);
    return n.misses >= 10 && !(n.stopsEarly && actual < planned);
  });
  const below = (n) => n.children.some((c) => off.includes(c) || below(c));
  const estimates = off
    .map((n) => ({
      node: n.label,
      planned: n.raw['Plan Rows'],
      actual: n.raw['Actual Rows'],
      factor: n.misses,
      first: !below(n),
      condition: condition(n.raw),
      depth: n.depth,
    }))
    .sort((a, b) => b.first - a.first || b.factor - a.factor);

  const removed = nodes
    .map((n) => {
      const count = sumOf(n.raw, ['Rows Removed by Filter', 'Rows Removed by Join Filter', 'Rows Removed by Index Recheck']) * n.loops;
      return { node: n.label, removed: Math.round(count), kept: Math.round(n.rows), condition: condition(n.raw) };
    })
    .filter((r) => r.removed >= 1000 && r.removed >= 10 * r.kept)
    .sort((a, b) => b.removed - a.removed);

  const spills = nodes.flatMap((n) => {
    const all = [n.raw, ...(n.raw.Workers ?? [])],
      why = [];
    const disk = all.filter((w) => w['Sort Space Type'] === 'Disk').reduce((sum, w) => sum + w['Sort Space Used'], 0);
    if (disk) why.push(`sort used ${kb(disk * 1024)} on disk`);
    if (n.raw['Hash Batches'] > 1)
      why.push(
        `hash split into ${n.raw['Hash Batches']} batches${n.raw['Original Hash Batches'] < n.raw['Hash Batches'] ? ` (planned ${n.raw['Original Hash Batches']}: more rows than estimated)` : ''}`,
      );
    const aggregate = all.reduce((sum, w) => sum + (w['HashAgg Batches'] > 1 || w['Disk Usage'] ? (w['Disk Usage'] ?? 0) : 0), 0);
    if (aggregate) why.push(`hash aggregate used ${kb(aggregate * 1024)} on disk`);
    if (n.raw['Lossy Heap Blocks']) why.push(`bitmap did not fit in memory: ${n.raw['Lossy Heap Blocks']} whole pages checked again`);
    if (!why.length && n.own.temp) why.push(`${kb(n.own.temp)} of temporary files`);
    return why.length ? [{ node: n.label, why: why.join('; ') }] : [];
  });

  const parallel = nodes
    .filter((n) => /^Gather/.test(n.raw['Node Type']))
    .map((n) => ({ node: n.label, planned: n.raw['Workers Planned'], launched: n.raw['Workers Launched'] }));

  const repeated = nodes
    .filter(
      (n) =>
        n.loops >= 100 &&
        (n.raw['Parent Relationship'] === 'SubPlan' ||
          (n.raw['Parent Relationship'] === 'Inner' && n.parent.raw['Node Type'] === 'Nested Loop')),
    )
    .filter((n) => n.raw['Parent Relationship'] === 'SubPlan' || n.total >= execution * 0.1)
    .map((n) => ({
      node: n.raw['Subplan Name'] ? `${n.raw['Subplan Name']}: ${n.label}` : n.label,
      subplan: n.raw['Parent Relationship'] === 'SubPlan',
      loops: n.loops,
      perLoop: n.raw['Actual Total Time'] ?? null,
      total: n.total,
    }));

  const triggers = (statement.Triggers ?? [])
    .map((t) => ({
      name: t['Constraint Name'] ? `foreign key or constraint ${t['Constraint Name']}` : t['Trigger Name'],
      relation: t.Relation,
      calls: t.Calls,
      time: t.Time ?? 0,
    }))
    .filter((t) => t.calls)
    .sort((a, b) => b.time - a.time);
  const heapFetches = nodes
    .filter((n) => n.raw['Heap Fetches'] * n.loops >= 1000 && n.raw['Heap Fetches'] >= 0.1 * n.raw['Actual Rows'])
    .map((n) => ({ node: n.label, fetches: n.raw['Heap Fetches'] * n.loops }));

  return {
    timed,
    execution,
    planning: statement['Planning Time'] ?? 0,
    outside: Math.max(0, execution - root.total),
    triggers,
    jit: statement.JIT?.Timing?.Total ?? 0,
    top: [...nodes]
      .filter((n) => n.loops)
      .sort((a, b) => b.own.time - a.own.time)
      .map((n) => ({
        node: n.label,
        own: n.own.time,
        share: execution ? n.own.time / execution : 0,
        loops: n.loops,
        processes: n.processes,
        rows: Math.round(n.rows),
        rounding: n.rounding,
        hit: n.own.hit,
        read: n.own.read,
        condition: condition(n.raw),
      })),
    estimates,
    removed,
    spills,
    parallel,
    repeated,
    heapFetches,
  };
}

const big = (n) => Math.round(n).toLocaleString('en-US');
const times = (n) => (n >= 1.95 ? n.toFixed(0) : n.toFixed(1));

function report(r, top) {
  print(
    `execution ${ms(r.execution)}, planning ${ms(r.planning)}${r.planning > Math.max(5, r.execution) ? ' (planning takes longer than running: prepared statements or fewer partitions and joins help)' : ''}`,
  );
  const section = (title, items, line) => {
    if (items.length) {
      print(`\n${title}`);
      items.slice(0, top).forEach((item) => print(`  ${line(item)}`));
      if (items.length > top) print(`  and ${items.length - top} more`);
    }
  };
  if (r.timed) {
    const rows = r.top.filter((n, i) => i === 0 || n.share >= 0.02).slice(0, top);
    print('\nTop nodes by own time (all loops, without the time of the nodes below)');
    print(
      table(
        [
          ['own time', 'share', 'loops', 'rows', 'cache / read', 'node'],
          ...rows.map((n) => [
            `${ms(n.own)}${n.rounding > n.own * 0.1 && n.rounding > 0.1 ? ` ±${ms(n.rounding)}` : ''}`,
            `${(n.share * 100).toFixed(0)}%`,
            big(n.loops),
            big(n.rows),
            `${kb(n.hit)} / ${kb(n.read)}`,
            n.node,
          ]),
        ].map((row) => ['', ...row]),
      ),
    );
    if (rows.some((n) => n.processes > 1)) print('  Below a Gather the time is the average per process, close to elapsed time.');
  } else print('\nNo times in this plan (TIMING OFF), so nodes are not ranked.');
  section(
    'Estimates off by 10 times or more (start with the first: errors grow upward)',
    r.estimates,
    (e) =>
      `${e.node}: planned ${big(e.planned)}, got ${big(e.actual)} per loop (${big(e.factor)}x)${e.first ? ' <- starts here' : ''}${e.condition ? `  ${e.condition}` : ''}`,
  );
  section('Rows read and thrown away', r.removed, (f) => `${f.node}: removed ${big(f.removed)}, kept ${big(f.kept)}  ${f.condition}`);
  section('Spilled to disk (work_mem too small, or too many rows)', r.spills, (s) => `${s.node}: ${s.why}`);
  section(
    'Run once per row',
    r.repeated,
    (s) =>
      `${s.node}: ${big(s.loops)} runs, ${ms(s.total)} in all${s.subplan ? ' (rewrite as a join or LATERAL, or index its condition)' : ''}`,
  );
  section(
    'Index-only scans that still read the table (VACUUM is behind)',
    r.heapFetches,
    (h) => `${h.node}: ${big(h.fetches)} table reads`,
  );
  section(
    'Parallel',
    r.parallel,
    (p) =>
      `${p.node}: ${p.launched} of ${p.planned} workers started${p.launched < p.planned ? ' <- fewer than planned: the time changes with server load' : ''}. Its own time is starting and waiting for them`,
  );
  const gap = r.outside - r.triggers.reduce((sum, t) => sum + t.time, 0);
  const outside = r.triggers.map((t) => `trigger ${t.name}${t.relation ? ` on ${t.relation}` : ''}: ${big(t.calls)} calls, ${ms(t.time)}`);
  if (r.jit > 0.1 * r.execution)
    outside.push(`JIT compiling: ${ms(r.jit)}, ${times((100 * r.jit) / r.execution)}% of the run (partly inside the nodes)`);
  if (r.timed && gap > Math.max(1, 0.05 * r.execution))
    outside.push(
      `${ms(gap)} in no node (${r.jit ? 'JIT was on, and loading the compiler is in no number: compare with SET jit = off' : 'start, end, writing data in CTEs'})`,
    );
  section('Time outside the plan nodes', outside, (line) => line);
  print('\nNot in these numbers: sending rows to the client, waiting for a free connection, network.');
}

runMain(import.meta.url, USAGE, { top: { type: 'string', default: '5' }, json: { type: 'boolean' } }, (values, [file, ...extra]) => {
  if (!file || extra.length) throw usageError('give one plan file, or - for standard input');
  const top = Number(values.top) || 5,
    result = readPlan(parsePlan(readText(file)));
  if (values.json) print(JSON.stringify({ tool: 'explain-read', ...result, top: result.top.slice(0, top) }, null, 1));
  else report(result, top);
});
