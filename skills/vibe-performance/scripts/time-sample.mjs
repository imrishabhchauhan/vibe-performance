#!/usr/bin/env node
// Times a URL or a shell command. Cold runs, new connections, kept connections and cache hits are never mixed in one number.
import { spawn } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import {
  NEEDED,
  addSecret,
  cacheState,
  headersFromEnv,
  kb,
  killTree,
  median,
  ms,
  print,
  readText,
  request,
  runMain,
  safe,
  safeUrl,
  shortHash,
  summarize,
  table,
  usageError,
  wholeNumber,
} from './lib.mjs';

const USAGE = `Usage: node time-sample.mjs <url> [options]
       node time-sample.mjs --command "<shell command>" [options]

  --runs N              counted runs per connection type (default 20)
  --warmup N            runs made first and reported apart (default 3, at least 1: the first run is cold)
  --parallel N          requests in flight at the same time (default 1). This is not a load test.
  --connection KIND     both, kept or new (default both)
  --method NAME         default GET, or POST with --body-file
  --body-file FILE      request body
  --header-env H=NAME   request header H with the value of environment variable NAME (repeatable)
  --timeout MS          per run (default 30000)
  --json                all samples as JSON, the input for compare.mjs
Exit code: 0 measured, 1 no good sample, 2 could not start.`;

export const sampleOptions = {
  runs: { type: 'string' },
  warmup: { type: 'string', default: '3' },
  parallel: { type: 'string', default: '1' },
  connection: { type: 'string' },
  method: { type: 'string' },
  'body-file': { type: 'string' },
  'header-env': { type: 'string', multiple: true },
  timeout: { type: 'string', default: '30000' },
  json: { type: 'boolean' },
};

export function readSettings(values, defaults) {
  const s = {
    runs: wholeNumber(values.runs ?? defaults.runs, '--runs', 1),
    warmup: wholeNumber(values.warmup, '--warmup', 1),
    parallel: wholeNumber(values.parallel, '--parallel', 1),
    timeout: wholeNumber(values.timeout, '--timeout', 1),
    connection: values.connection ?? defaults.connection,
    headers: headersFromEnv(values['header-env']),
    body: values['body-file'] ? Buffer.from(readText(values['body-file'])) : undefined,
  };
  if (!['both', 'kept', 'new'].includes(s.connection)) throw usageError('--connection must be both, kept or new');
  s.method = (values.method ?? (s.body ? 'POST' : 'GET')).toUpperCase();
  if (s.body && !s.headers['content-type'])
    s.headers['content-type'] = /^\s*[[{]/.test(s.body.toString()) ? 'application/json' : 'text/plain';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(s.method))
    console.error(`warning: every run sends ${s.method}, warm-up too. If it writes, it writes each time.`);
  return s;
}

/** Opens a URL or command. `take(connection)` makes one run and returns one sample. */
export function openTarget(target, isCommand, settings) {
  if (isCommand) return commandTarget(target, settings);
  if (!/^https?:\/\//.test(target)) throw usageError(`"${safe(target)}" is not an http or https URL`);
  const { Agent } = target.startsWith('https') ? https : http;
  const agents = { kept: new Agent({ keepAlive: true, maxSockets: settings.parallel }), new: new Agent({ keepAlive: false }) };
  return {
    kind: 'url',
    name: `${settings.method} ${safeUrl(target)}`,
    modes: settings.connection === 'both' ? ['kept', 'new'] : [settings.connection],
    async take(connection) {
      const r = await request(target, { ...settings, agent: agents[connection] });
      const cache = cacheState(r.headers);
      return {
        // What really happened decides the group: a server may close a connection that we wanted to keep.
        group: `${r.status ? (r.reused ? 'kept' : 'new') : connection} connection${cache ? `, cache ${cache}` : ''}`,
        good: !r.error && r.status < 400,
        status: r.status,
        connect: r.connect,
        firstByte: r.firstByte,
        total: r.total,
        bytes: r.bytes,
        bodyBytes: r.body.length,
        hash: r.hash,
        error: r.error,
      };
    },
    close: () => Object.values(agents).forEach((agent) => agent.destroy()),
  };
}

function commandTarget(command, { timeout }) {
  for (const [, name] of command.matchAll(/[$%](?:env:|\{)?([A-Za-z_]\w*)/g)) if (process.env[name]) addSecret(process.env[name]);
  const running = new Set();
  const stopAll = () => running.forEach(killTree);
  process.once('exit', stopAll);
  const run = (line) =>
    new Promise((resolve) => {
      const start = performance.now(),
        out = [];
      let firstByte = null,
        stderr = '',
        late = false;
      const child = spawn(line, {
        shell: true,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      running.add(child);
      const timer = setTimeout(() => {
        late = true;
        killTree(child);
      }, timeout);
      child.stdout.on('data', (chunk) => {
        firstByte ??= performance.now() - start;
        out.push(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-2000);
      });
      child.on('error', (error) => {
        stderr = error.message;
      });
      child.on('close', (code) => {
        const total = performance.now() - start,
          body = Buffer.concat(out);
        clearTimeout(timer);
        running.delete(child);
        resolve({
          group: 'command',
          good: code === 0 && !late,
          status: late ? 'timeout' : `exit ${code}`,
          connect: null,
          firstByte,
          total,
          bytes: body.length,
          bodyBytes: body.length,
          hash: shortHash(body),
          error: code === 0 && !late ? null : safe(stderr.trim().split(/\r?\n/).at(-1) || `exit code ${code}`),
        });
      });
    });
  return {
    kind: 'command',
    name: safe(command),
    modes: ['command'],
    take: () => run(command),
    close: stopAll,
    shellCost: () => run('exit 0'),
  };
}

/** Runs `tasks` with at most `parallel` at a time and keeps their order in the result. */
export async function inParallel(tasks, parallel) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
      }
    }),
  );
  return results;
}

export async function warmUp(target, { warmup, parallel }) {
  const taken = [];
  for (const mode of target.modes) {
    // One worker at a time would open one connection only, so each parallel worker gets its own warm-up.
    for (let i = 0; i < warmup; i++)
      taken.push(
        ...(await inParallel(
          Array(parallel).fill(() => target.take(mode)),
          parallel,
        )),
      );
  }
  return taken;
}

export function groupSamples(samples) {
  const groups = Object.groupBy(samples, (s) => s.group);
  return Object.entries(groups).map(([name, all]) => {
    const good = all.filter((s) => s.good);
    const pick = (key) => summarize(good.map((s) => s[key]).filter((v) => v != null));
    return {
      name,
      runs: all.length,
      errors: all.length - good.length,
      total: pick('total'),
      firstByte: pick('firstByte'),
      connect: pick('connect'),
      samples: all,
    };
  });
}

const count = (values) =>
  Object.entries(Object.groupBy(values, String))
    .sort((a, b) => b[1].length - a[1].length)
    .map(([v, all]) => `${v} x${all.length}`)
    .join(', ');

/** Shows if the work happened: status codes, sizes and body hashes. */
export function describeAnswers(samples) {
  const hashes = new Set(samples.map((s) => s.hash)),
    sizes = samples.map((s) => s.bodyBytes),
    sent = samples.map((s) => s.bytes);
  const [low, high] = [Math.min(...sizes), Math.max(...sizes)];
  const size = `${low === high ? kb(low) : `${kb(low)} to ${kb(high)}`}${median(sent) < median(sizes) ? ` (${kb(median(sent))} sent)` : ''}`;
  const same = hashes.size === 1 ? `always the same, hash ${[...hashes][0]}` : `${hashes.size} different bodies in ${samples.length} runs`;
  return `status ${count(samples.map((s) => s.status))}; body ${size}, ${same}`;
}

function report(result) {
  const { groups, warmup, settings } = result;
  print(
    `${result.target}\n${settings.runs} runs${groups.length > 1 ? ' per type' : ''}, ${settings.parallel} at a time. Warm-up, not counted: ${warmup.map((s) => ms(s.total)).join(', ')}\n`,
  );
  const range = (v) => (v.n ? `${ms(v.min)} to ${ms(v.max)}` : '-');
  const rows = groups.map(({ name, runs, errors, total: t, firstByte, connect }) => [
    name,
    `${runs - errors}/${runs}`,
    ms(t.median),
    range(t),
    t.n ? `${ms(t.p25)} to ${ms(t.p75)}` : '-',
    ms(firstByte.median),
    ms(connect.median),
    ms(t.p95),
    ms(t.p99),
  ]);
  const head = ['group', 'good', 'median', 'range', 'middle half', 'first byte', 'connect', 'p95', 'p99'];
  const shown = head.map((_, i) => i < 5 || rows.some((row) => row[i] !== '-'));
  print(table([head, ...rows].map((row) => row.filter((_, i) => shown[i]))));
  for (const g of groups)
    print(
      `\n${g.name}: ${describeAnswers(g.samples)}${g.errors ? `\n  ERRORS, not in the times: ${count(g.samples.filter((s) => !s.good).map((s) => s.error ?? `status ${s.status}`))}` : ''}`,
    );
  result.notes.forEach((note) => print(`note: ${note}`));
}

function notesFor({ groups, settings, target, shellMs }) {
  const notes = [],
    fewest = Math.min(...groups.map((g) => g.total.n));
  for (const [name, needed] of Object.entries(NEEDED)) {
    if (fewest < needed) {
      notes.push(
        `${name} not shown under ${needed} good samples (fewest here: ${fewest}): with fewer, the chance that even one sample lies beyond the real ${name} is under 95%.`,
      );
      break;
    }
  }
  if (shellMs != null) notes.push(`the times include about ${ms(shellMs)} to start the shell.`);
  if (settings.connection !== 'new' && !shellMs && !groups.some((g) => g.name.startsWith('kept')))
    notes.push('the server closed every connection, so no kept connection could be timed.');
  if (groups.some((g) => g.name.includes('hit')) && groups.some((g) => g.name.includes('miss')))
    notes.push('some answers came from a cache and some did not, so they are timed apart.');
  if (groups.some((g) => g.samples.some((s) => s.status >= 300 && s.status < 400)))
    notes.push('redirects are not followed: a 3xx line times the redirect, not the page.');
  for (const g of groups) {
    const times = g.samples.filter((s) => s.good).map((s) => s.total),
      quarter = Math.floor(times.length / 4);
    if (quarter >= 3 && median(times.slice(0, quarter)) > 1.5 * median(times.slice(-quarter)))
      notes.push(`${g.name}: the first runs were slower than the last, so it was still warming up. Raise --warmup.`);
  }
  if (target.startsWith('GET') && groups.every((g) => g.samples.every((s) => s.bodyBytes === 0)))
    notes.push('every body was empty. Check that the work happened.');
  return notes;
}

runMain(import.meta.url, USAGE, { ...sampleOptions, command: { type: 'string' } }, async (values, [url, ...extra]) => {
  if (!url === !values.command || extra.length) throw usageError('give one URL or one --command');
  const settings = readSettings(values, { runs: 20, connection: 'both' });
  const target = openTarget(url ?? values.command, !url, settings);
  try {
    const warmup = await warmUp(target, settings);
    const shellMs = target.shellCost ? median((await inParallel(Array(5).fill(target.shellCost), 1)).map((s) => s.total)) : null;
    const tasks = Array.from({ length: settings.runs }, () => target.modes.map((mode) => () => target.take(mode))).flat();
    const samples = await inParallel(tasks, settings.parallel);
    const groups = groupSamples(samples);
    const { runs, parallel, connection } = settings;
    const result = {
      tool: 'time-sample',
      target: target.name,
      at: new Date().toISOString(),
      settings: { runs, warmup: settings.warmup, parallel, connection },
      shellMs,
      warmup,
      groups,
    };
    result.notes = notesFor(result);
    if (values.json) print(JSON.stringify(result, null, 1));
    else report(result);
    return samples.some((s) => s.good) ? 0 : 1;
  } finally {
    target.close();
  }
});
