#!/usr/bin/env node
// Says if B is faster than A, or that the samples cannot tell.
//
// Method. The change is median(B) / median(A) - 1. A bootstrap gives its range: draw both sides again with
// replacement 4,000 times and look where the change falls. It needs no bell curve, and the median ignores the odd
// slow run, which fits small, skewed timing samples. Two ranges answer two different questions:
//   99% range excludes 0, and the change is at least --min-change  -> faster or slower
//   90% range lies fully inside +/- --min-change                   -> no measurable difference (a standard equivalence test)
//   neither                                                        -> inconclusive: too much noise or too few runs
// Simulated with equal sides (400 repeats each; 5 to 30 runs; normal, long-tailed, two-peaked, tied times):
// a false "faster" or "slower" came up in under 2% of cases. Live runs look at most three times, so up to three times that.
import { median, ms, percent, print, readText, runMain, seededRandom, usageError, wholeNumber } from './lib.mjs';
import { describeAnswers, inParallel, openTarget, readSettings, sampleOptions, warmUp } from './time-sample.mjs';

const USAGE = `Usage: node compare.mjs before.json after.json          two files from time-sample.mjs --json
       node compare.mjs <url A> <url B> [options]      both live, in the order A B B A
       node compare.mjs --command "<A>" "<B>" [options]

  --min-change PCT      smallest change that matters (default 5)
  --metric NAME         total or first-byte (default total)
  --fail-if-slower      exit code 1 when B is slower, 2 when the runs cannot tell
  --json
  --max-runs N          live only: while noise hides the answer, add runs up to N (default 3 x --runs)
Live runs also take the time-sample options (--runs default 30, --connection default kept). Prefer live runs:
two files measured at different times also differ by what else the machine and network were doing.
Headers go to both addresses: do not mix your own site with somebody else's.
Verdicts: faster, slower, no measurable difference, inconclusive.`;

const ROUNDS = 4000,
  FEWEST = 5;

export function changeRange(a, b, seed = 1) {
  const random = seededRandom(seed);
  const draw = (values) => median(values.map(() => values[Math.floor(random() * values.length)]));
  const changes = Float64Array.from({ length: ROUNDS }, () => draw(b) / draw(a) - 1).sort();
  const at = (q) => changes[Math.min(ROUNDS - 1, Math.floor(q * ROUNDS))];
  return { change: median(b) / median(a) - 1, wide: [at(0.005), at(0.995)], narrow: [at(0.05), at(0.95)] };
}

/** Verdict from two lists of samples with { good, status, bodyBytes, hash, [metric] }. */
export function judge(a, b, { metric = 'total', minChange = 0.05 } = {}) {
  const times = [a, b].map((side) =>
    side
      .filter((s) => s.good)
      .map((s) => s[metric])
      .filter((v) => v != null),
  );
  const { warnings, blocking } = compareAnswers(a, b);
  const result = {
    verdict: 'inconclusive',
    reason: '',
    good: times.map((t) => t.length),
    runs: [a.length, b.length],
    medians: times.map((t) => (t.length ? median(t) : null)),
    warnings,
  };
  if (Math.min(...result.good) < FEWEST)
    return { ...result, reason: `fewer than ${FEWEST} good runs on one side`, warnings: [...blocking, ...warnings] };
  const { change, wide, narrow } = changeRange(...times);
  Object.assign(result, { change, range99: wide });
  if (blocking.length) return { ...result, reason: blocking.join('; ') };
  if (Math.abs(change) >= minChange && (wide[1] < 0 || wide[0] > 0)) result.verdict = change < 0 ? 'faster' : 'slower';
  else if (narrow[0] > -minChange && narrow[1] < minChange) result.verdict = 'no measurable difference';
  else
    Object.assign(result, {
      needsMoreRuns: true,
      reason: `the noise is larger than the ${percent(minChange, 0).slice(1)} limit. Use more runs or a quieter machine`,
    });
  return result;
}

/** A faster wrong answer is not faster: `blocking` stops a verdict, `warnings` need a look. */
export function compareAnswers(a, b) {
  const sides = [a, b].map((all) => {
    const good = all.filter((s) => s.good);
    return {
      failed: (all.length - good.length) / all.length,
      errors: all.length - good.length,
      statuses: [...new Set(good.map((s) => s.status))].sort().join('/'),
      hashes: new Set(good.map((s) => s.hash)),
      size: good.length ? median(good.map((s) => s.bodyBytes)) : 0,
    };
  });
  const [A, B] = sides,
    blocking = [],
    warnings = [];
  if (A.failed !== B.failed) blocking.push(`errors differ: A ${A.errors} of ${a.length}, B ${B.errors} of ${b.length}`);
  else if (A.errors) warnings.push(`both sides had errors (${A.errors} and ${B.errors}); only good runs are timed`);
  if (A.statuses && B.statuses && A.statuses !== B.statuses) blocking.push(`status differs: A ${A.statuses}, B ${B.statuses}`);
  if (!A.statuses || !B.statuses) return { blocking, warnings }; // one side has no good answer to compare
  if (/(^|\/)3\d\d/.test(`${A.statuses}/${B.statuses}`)) warnings.push('a redirect was timed, not the page behind it. Is it a login page?');
  if (A.size !== B.size) warnings.push(`body size differs: A ${A.size} bytes, B ${B.size} bytes. Check that both give the right answer`);
  else if (A.hashes.size === 1 && B.hashes.size === 1 && A.size && ![...A.hashes].every((h) => B.hashes.has(h)))
    warnings.push('same size, different content (body hash). Check that both give the right answer');
  if (Math.max(A.hashes.size, B.hashes.size) > 1) warnings.push('the body changes between runs, so the hash cannot prove equal answers');
  return { blocking, warnings };
}

function readResult(file) {
  const result = JSON.parse(readText(file));
  if (result.tool !== 'time-sample') throw new Error(`${file} is not a result of time-sample.mjs --json`);
  return result;
}

/** Pairs the groups both sides have (kept with kept, cache hit with cache hit). A failed run without a partner group still counts. */
export function pairGroups(a, b) {
  const [inA, inB] = [a, b].map((side) => new Set(side.map((s) => s.group)));
  const shared = [...inA].filter((name) => inB.has(name));
  const describe = (names) => [...names].join('; ');
  if (!shared.length)
    return { pairs: [['all runs', a, b]], notes: [`A and B never ran the same way. A: ${describe(inA)}. B: ${describe(inB)}.`] };
  const of = (side, name) => side.filter((s) => s.group === name || (!s.good && !shared.includes(s.group)));
  const pairs = shared.map((name) => [name, of(a, name), of(b, name)]);
  const left = [...inA, ...inB].filter((name) => !shared.includes(name));
  return { pairs, notes: left.length ? [`only one side has runs of this type, so they are not compared: ${describe(left)}`] : [] };
}

function compareFiles(files, options) {
  const [a, b] = files.map(readResult);
  const { pairs, notes } = pairGroups(...[a, b].map((r) => r.groups.flatMap((g) => g.samples)));
  notes.push('A and B were measured at different times, so part of a change can come from the machine or network.');
  if (a.settings.parallel !== b.settings.parallel)
    notes.push(`different --parallel: A ${a.settings.parallel}, B ${b.settings.parallel}. The times are not comparable.`);
  return { names: [a.target, b.target], notes, results: judgeAll(pairs, options) };
}

const judgeAll = (pairs, options) =>
  pairs.map(([group, a, b]) => ({ group, ...judge(a, b, options), answers: [describeAnswers(a), describeAnswers(b)] }));

/** Measures both live. While noise hides the answer, it adds more runs, up to --max-runs. */
export async function compareLive(targets, isCommand, settings, options) {
  const sides = targets.map((target) => openTarget(target, isCommand, settings)),
    taken = [[], []];
  try {
    for (const side of sides) await warmUp(side, settings);
    for (let round = 0; ; round++) {
      for (const mode of sides[0].modes) {
        // A B B A: a machine that slowly gets busier then hits both sides equally.
        for (const side of round % 2 ? [1, 0] : [0, 1]) {
          taken[side].push(
            ...(await inParallel(
              Array(settings.parallel).fill(() => sides[side].take(mode)),
              settings.parallel,
            )),
          );
        }
      }
      if ((round + 1) % settings.runs) continue;
      const { pairs, notes } = pairGroups(...taken),
        results = judgeAll(pairs, options);
      if (round + 1 >= settings.maxRuns || !results.some((r) => r.needsMoreRuns))
        return { names: sides.map((s) => s.name), notes, results };
    }
  } finally {
    sides.forEach((side) => side.close());
  }
}

runMain(
  import.meta.url,
  USAGE,
  {
    ...sampleOptions,
    command: { type: 'boolean' },
    'min-change': { type: 'string', default: '5' },
    metric: { type: 'string', default: 'total' },
    'max-runs': { type: 'string' },
    'fail-if-slower': { type: 'boolean' },
  },
  async (values, targets) => {
    if (targets.length !== 2) throw usageError('give two files, two URLs or two commands');
    const minChange = Number(values['min-change']) / 100,
      metric = { total: 'total', 'first-byte': 'firstByte' }[values.metric];
    if (!(minChange > 0) || !metric) throw usageError('--min-change must be above 0 and --metric must be total or first-byte');
    const live = values.command || targets.every((t) => /^https?:\/\//.test(t));
    const options = { metric, minChange };
    let compared;
    if (live) {
      const settings = readSettings(values, { runs: 30, connection: 'kept' });
      settings.maxRuns = values['max-runs'] ? wholeNumber(values['max-runs'], '--max-runs', settings.runs) : settings.runs * 3;
      compared = await compareLive(targets, values.command, settings, options);
    } else compared = compareFiles(targets, options);
    const { names, notes, results } = compared;
    if (values.json)
      print(JSON.stringify({ tool: 'compare', a: names[0], b: names[1], metric: values.metric, minChange, notes, results }, null, 1));
    else {
      print(`A: ${names[0]}\nB: ${names[1]}`);
      for (const r of results) {
        print(
          `\n${r.group}: ${r.verdict.toUpperCase()}${r.change != null && r.warnings.some((w) => w.includes('Check')) ? ', BUT THE ANSWERS DIFFER' : ''}${r.reason ? ` (${r.reason})` : ''}`,
        );
        if (r.change != null)
          print(
            `  ${values.metric} median: A ${ms(r.medians[0])}, B ${ms(r.medians[1])}, change ${percent(r.change)} (99% range ${percent(r.range99[0])} to ${percent(r.range99[1])})`,
          );
        print(`  good runs: A ${r.good[0]} of ${r.runs[0]}, B ${r.good[1]} of ${r.runs[1]}`);
        r.warnings.forEach((w) => print(`  warning: ${w}`));
        if (r.warnings.length || r.reason) print(`  A: ${r.answers[0]}\n  B: ${r.answers[1]}`);
      }
      notes.forEach((note) => print(`note: ${note}`));
    }
    if (!values['fail-if-slower']) return 0;
    if (results.some((r) => r.verdict === 'slower')) return 1;
    return results.some((r) => r.verdict === 'inconclusive') ? 2 : 0; // no answer is not a pass
  },
);
