import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { compareLive, judge, pairGroups } from '../skills/vibe-performance/scripts/compare.mjs';
import { seededRandom } from '../skills/vibe-performance/scripts/lib.mjs';
import { run } from './helpers/run.mjs';
import { delayServer } from './helpers/servers.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const settings = { runs: 30, maxRuns: 90, warmup: 3, parallel: 1, connection: 'kept', headers: {}, method: 'GET', timeout: 5000 };
const live = async (a, b) => (await compareLive([a.url, b.url], false, settings, { metric: 'total', minChange: 0.05 })).results[0];
const samples = (times, extra = {}) =>
  times.map((total) => ({ good: true, status: 200, total, bodyBytes: 5, hash: 'h', group: 'kept connection', ...extra }));

test('--fail-if-slower does not pass when B never works', async () => {
  const args = ['--command', 'node -e 0', 'node -e process.exit(1)', '--runs', '5', '--max-runs', '5', '--warmup', '1'];
  const plain = await run('compare.mjs', args);
  assert.match(plain.stdout, /INCONCLUSIVE/);
  assert.equal(plain.code, 0);
  assert.equal((await run('compare.mjs', [...args, '--fail-if-slower'])).code, 2);
});

test('two redirects are not a fair answer', () => {
  const times = Array(12).fill(10);
  assert.match(judge(samples(times, { status: 302 }), samples(times, { status: 302 })).warnings.join(), /a redirect was timed/);
  assert.doesNotMatch(judge(samples(times), samples(times)).warnings.join(), /redirect/);
});

test('two equal servers: a false claim in at most 1 of 20 repeats, and mostly "no measurable difference"', async (t) => {
  const [a, b] = await Promise.all([1, 2].map(() => delayServer({ delay: 20, noise: 0.06 })));
  try {
    const verdicts = [];
    for (let i = 0; i < 20; i++) verdicts.push((await live(a, b)).verdict);
    const count = (...words) => verdicts.filter((v) => words.includes(v)).length;
    t.diagnostic(`${count('no measurable difference')} of 20`);
    assert.ok(count('faster', 'slower') <= 1, verdicts.join(', '));
    // On a busy computer "inconclusive" is an honest answer.
    assert.ok(count('no measurable difference') >= 15, verdicts.join(', '));
  } finally {
    await a.stop();
    await b.stop();
  }
});

test('a real 20% change is found, in both directions', async (t) => {
  const [slow, fast] = await Promise.all([20, 16].map((delay) => delayServer({ delay, noise: 0.1 })));
  try {
    for (let i = 0; i < 5; i++) {
      const down = await live(slow, fast),
        up = await live(fast, slow);
      assert.equal(down.verdict, 'faster', JSON.stringify(down.range99));
      assert.equal(up.verdict, 'slower', JSON.stringify(up.range99));
      if (!i)
        t.diagnostic(`change ${(down.change * 100).toFixed(1)}%, 99% range ${down.range99.map((v) => (v * 100).toFixed(1)).join(' to ')}%`);
    }
  } finally {
    await slow.stop();
    await fast.stop();
  }
});

test('a fast server that returns errors, or another status, is not called faster', async () => {
  const [good, broken, empty] = await Promise.all(
    [{ delay: 20 }, { delay: 1, status: 500 }, { delay: 1, status: 204, body: '' }].map(delayServer),
  );
  try {
    const error = await live(good, broken),
      other = await live(good, empty);
    assert.equal(error.verdict, 'inconclusive');
    assert.match(error.warnings.join(), /errors differ: A 0 of \d+, B/);
    assert.equal(other.verdict, 'inconclusive');
    assert.match(other.reason, /status differs/);
    const cli = await run('compare.mjs', [good.url, broken.url, '--runs', '6']);
    assert.match(cli.stdout, /INCONCLUSIVE \(fewer than 5 good runs/);
    assert.doesNotMatch(cli.stdout, /body size differs/, 'an error page is not compared with a good answer');
    assert.doesNotMatch(cli.stdout, /FASTER/);
  } finally {
    for (const s of [good, broken, empty]) await s.stop();
  }
});

test('a faster answer with another body gets a loud warning', async () => {
  const [full, short] = await Promise.all(
    [
      { delay: 20, body: 'all 500 rows' },
      { delay: 5, body: 'none' },
    ].map(delayServer),
  );
  try {
    assert.match(
      (await run('compare.mjs', [full.url, short.url, '--runs', '8'])).stdout,
      /FASTER, BUT THE ANSWERS DIFFER[\s\S]*body size differs: A 12 bytes, B 4 bytes/,
    );
  } finally {
    await full.stop();
    await short.stop();
  }
});

test('two result files, also as PowerShell 5 writes them (UTF-16)', async () => {
  const server = await delayServer({ delay: 10 }),
    slow = await delayServer({ delay: 14 });
  try {
    const [a, b] = [path.join(dir, 'a.json'), path.join(dir, 'b.json')];
    fs.writeFileSync(a, (await run('time-sample.mjs', [server.url, '--runs', '25', '--json'])).stdout);
    fs.writeFileSync(b, Buffer.from(`\ufeff${(await run('time-sample.mjs', [slow.url, '--runs', '25', '--json'])).stdout}`, 'utf16le'));
    const r = await run('compare.mjs', [a, b, '--fail-if-slower']);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /kept connection: SLOWER/);
    assert.match(r.stdout, /new connection: SLOWER/);
    assert.match(r.stdout, /measured at different times/);
    assert.equal((await run('compare.mjs', [a, a, '--fail-if-slower'])).code, 0);
  } finally {
    await server.stop();
    await slow.stop();
  }
});

test('false alarms stay under 2% for skewed, two-peaked and tied times', () => {
  const random = seededRandom(5),
    normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const shapes = {
    skewed: () => 100 * Math.exp(0.2 * normal()),
    'long tail': () => 100 * (random() < 0.1 ? 1 + 3 * random() : 1 + 0.03 * normal()),
    'two peaks': () => (random() < 0.5 ? 100 : 116) + normal(),
    ties: () => 100 + Math.round(3 * normal()),
  };
  for (const [name, shape] of Object.entries(shapes)) {
    let wrong = 0;
    for (let i = 0; i < 100; i++)
      wrong += /faster|slower/.test(judge(samples(Array.from({ length: 12 }, shape)), samples(Array.from({ length: 12 }, shape))).verdict);
    assert.ok(wrong <= 2, `${name}: ${wrong} false alarms in 100`);
  }
});

test('too few runs or too much noise is "inconclusive", and one slow run does not decide', () => {
  assert.equal(judge(samples([10, 10, 10, 10]), samples([5, 5, 5, 5])).verdict, 'inconclusive');
  const noisy = [50, 90, 100, 140, 60, 130, 95, 105];
  const r = judge(samples(noisy), samples(noisy.map((v) => v * 0.93)));
  assert.equal(r.verdict, 'inconclusive');
  assert.ok(r.needsMoreRuns);
  const steady = Array(20)
    .fill(0)
    .map((_, i) => 100 + (i % 3));
  assert.equal(judge(samples(steady), samples([...steady.slice(1), 9000])).verdict, 'no measurable difference');
});

test('a small but certain change stays below the limit that matters', () => {
  const steady = Array(20)
    .fill(0)
    .map((_, i) => 100 + (i % 3) * 0.1);
  assert.equal(judge(samples(steady), samples(steady.map((v) => v * 0.98))).verdict, 'no measurable difference');
  assert.equal(judge(samples(steady), samples(steady.map((v) => v * 0.98)), { minChange: 0.01 }).verdict, 'faster');
});

test('failed runs of another connection type still count against a side', () => {
  const a = samples(Array(10).fill(100)),
    b = [...samples(Array(10).fill(50)), ...samples([1, 1], { good: false, status: 0, group: 'new connection' })];
  const { pairs } = pairGroups(a, b);
  assert.equal(judge(pairs[0][1], pairs[0][2]).verdict, 'inconclusive');
});
