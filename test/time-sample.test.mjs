import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { cacheState, safe, safeUrl, summarize, addSecret } from '../skills/vibe-performance/scripts/lib.mjs';
import { run } from './helpers/run.mjs';
import { delayServer, serve } from './helpers/servers.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'time-sample-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sample = async (...args) => {
  const r = await run('time-sample.mjs', [...args, '--json']);
  return { ...r, result: r.stdout && JSON.parse(r.stdout) };
};

test('times a known delay, keeps the slow first run out, and separates new from kept connections', async () => {
  const server = await delayServer({ delay: 30, firstDelay: 300 });
  try {
    const { result, code } = await sample(server.url, '--runs', '10');
    assert.equal(code, 0);
    assert.ok(result.warmup[0].total >= 300);
    assert.deepEqual(result.groups.map((g) => g.name).sort(), ['kept connection', 'new connection']);
    for (const g of result.groups) {
      assert.equal(g.total.n, 10);
      assert.ok(g.total.median >= 30 && g.total.median < 45, `median ${g.total.median}`);
      assert.ok(g.total.max < 300, 'the cold run is not in the counted runs');
    }
    assert.equal(result.groups.find((g) => g.name === 'kept connection').connect.n, 0);
  } finally {
    await server.stop();
  }
});

test('first byte and total are different things', async () => {
  const server = await serve((req, res) => {
    res.write('a');
    setTimeout(() => res.end('b'), 80);
  });
  try {
    const [g] = (await sample(server.url, '--runs', '5', '--connection', 'kept')).result.groups;
    assert.ok(g.total.median - g.firstByte.median > 60);
  } finally {
    await server.stop();
  }
});

test('p95 needs 59 good samples and p99 needs 299', async () => {
  const numbers = (n) => Array.from({ length: n }, (_, i) => i + 1);
  assert.equal(summarize(numbers(58)).p95, null);
  assert.equal(summarize(numbers(59)).p95, 57);
  assert.equal(summarize(numbers(298)).p99, null);
  assert.equal(summarize(numbers(299)).p99, 297);
  const server = await serve((req, res) => res.end('ok'));
  try {
    const few = await run('time-sample.mjs', [server.url, '--runs', '20']);
    assert.match(few.stdout, /p95 not shown under 59 good samples \(fewest here: 20\)/);
    const many = await run('time-sample.mjs', [server.url, '--runs', '60', '--connection', 'kept']);
    assert.match(many.stdout, /p95/);
    assert.match(many.stdout, /p99 not shown under 299/);
  } finally {
    await server.stop();
  }
});

test('errors are counted and never timed; the exit code tells when nothing worked', async () => {
  let calls = 0;
  const server = await serve((req, res) => {
    if (req.url === '/bad' || (req.url === '/half' && calls++ % 2)) res.writeHead(500);
    res.end('x');
  });
  try {
    const half = await sample(`${server.url}/half`, '--runs', '10', '--connection', 'kept');
    assert.equal(half.result.groups[0].errors, 5);
    assert.equal(half.result.groups[0].total.n, 5);
    assert.equal((await sample(`${server.url}/bad`, '--runs', '3')).code, 1);
  } finally {
    await server.stop();
  }
  assert.equal((await run('time-sample.mjs', [server.url, '--runs', '2'])).code, 1, 'a dead server');
});

test('body hashes show if the answer changes; compressed size is apart from real size', async () => {
  let n = 0;
  const server = await serve((req, res) => res.end(req.url === '/same' ? 'same' : `n${n++}`));
  try {
    assert.match((await run('time-sample.mjs', [`${server.url}/same`, '--runs', '4'])).stdout, /always the same, hash/);
    assert.match(
      (await run('time-sample.mjs', [`${server.url}/change`, '--runs', '4', '--connection', 'kept'])).stdout,
      /4 different bodies in 4 runs/,
    );
  } finally {
    await server.stop();
  }
});

test('cache hits and misses are timed apart', async () => {
  let n = 0;
  const server = await serve((req, res) => {
    res.setHeader('x-cache', n++ % 2 ? 'HIT' : 'MISS');
    res.end('x');
  });
  try {
    const { result } = await sample(server.url, '--runs', '8', '--connection', 'kept');
    assert.deepEqual(result.groups.map((g) => g.name).sort(), ['kept connection, cache hit', 'kept connection, cache miss']);
  } finally {
    await server.stop();
  }
  assert.equal(cacheState({ 'x-cache': 'Hit from cloudfront' }), 'hit');
  assert.equal(cacheState({ 'cf-cache-status': 'DYNAMIC' }), 'miss');
  assert.equal(cacheState({ age: '12' }), 'hit');
  assert.equal(cacheState({}), null);
});

test('a server that closes connections is reported, not hidden', async () => {
  const server = await delayServer({ close: true });
  try {
    const r = await run('time-sample.mjs', [server.url, '--runs', '5', '--connection', 'kept']);
    assert.match(r.stdout, /the server closed every connection/);
    assert.doesNotMatch(r.stdout, /^kept connection/m);
  } finally {
    await server.stop();
  }
});

test('method, body and secret headers reach the server; the secret is never printed', async () => {
  const got = [],
    file = path.join(dir, 'body.json');
  fs.writeFileSync(file, '{"q":1}');
  const server = await serve(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    got.push([req.method, body, req.headers['content-type'], req.headers.authorization]);
    res.end(req.headers.authorization);
  });
  try {
    const env = { API_AUTH: 'Bearer top-secret-token' };
    const r = await run(
      'time-sample.mjs',
      [`${server.url}/?token=abc123`, '--runs', '2', '--body-file', file, '--header-env', 'Authorization=API_AUTH'],
      { env },
    );
    assert.deepEqual(got[0], ['POST', '{"q":1}', 'application/json', 'Bearer top-secret-token']);
    assert.match(r.stderr, /sends POST/);
    assert.doesNotMatch(r.all, /top-secret-token|abc123/);
    const missing = await run('time-sample.mjs', [server.url, '--header-env', 'Authorization=NOT_SET_HERE']);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /NOT_SET_HERE is not set/);
    const value = await run('time-sample.mjs', [server.url, '--header-env', 'X-Api-Key=sk_live_123456']);
    assert.equal(value.code, 2);
    assert.doesNotMatch(value.all, /sk_live/, 'a secret given instead of a name is not repeated');
  } finally {
    await server.stop();
  }
});

test('commands: time, exit code, timeout, and no secret from the error text', async () => {
  const node = `"${process.execPath}"`;
  const good = await sample('--command', `${node} -e "setTimeout(console.log,150,1)"`, '--runs', '3', '--warmup', '1');
  assert.ok(good.result.groups[0].total.median > 150);
  assert.ok(good.result.shellMs > 0);
  const script = path.join(dir, 'fail.mjs');
  fs.writeFileSync(script, 'console.error("cannot open postgres://me:hunter2hunter2@db/x with " + process.env.DB_SECRET); process.exit(3)');
  const name = process.platform === 'win32' ? '%DB_SECRET%' : '$DB_SECRET';
  const bad = await run('time-sample.mjs', ['--command', `${node} "${script}" ${name}`, '--runs', '2', '--warmup', '1'], {
    env: { DB_SECRET: 'swordfish-9000' },
  });
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /exit 3/);
  assert.doesNotMatch(bad.all, /swordfish|hunter2/);
  const slow = await run('time-sample.mjs', [
    '--command',
    `${node} -e "setTimeout(()=>1,20000)"`,
    '--runs',
    '1',
    '--warmup',
    '1',
    '--timeout',
    '700',
  ]);
  assert.match(slow.stdout, /timeout/);
});

test('parallel runs overlap', async () => {
  let now = 0,
    most = 0;
  const server = await serve((req, res) => {
    most = Math.max(most, ++now);
    setTimeout(() => {
      now--;
      res.end('x');
    }, 40);
  });
  try {
    await run('time-sample.mjs', [server.url, '--runs', '20', '--parallel', '5', '--connection', 'kept']);
    assert.equal(most, 5);
  } finally {
    await server.stop();
  }
});

test('wrong input: exit code 2', async () => {
  for (const args of [
    [],
    ['ftp://x'],
    ['http://x', '--runs', '0'],
    ['http://x', '--warmup', '0'],
    ['http://x', '--nope'],
    ['http://x', '--header-env', 'Cookie: abc'],
  ]) {
    assert.equal((await run('time-sample.mjs', args)).code, 2, args.join(' '));
  }
});

test('secrets are removed from any text and from URLs', () => {
  addSecret('session=abcdef123456');
  assert.equal(safe('failed for abcdef123456'), 'failed for [hidden]');
  assert.equal(safe('postgres://u:p4ss@host/db'), 'postgres://[hidden]@host/db');
  assert.equal(
    safe('curl -H "Authorization: Bearer abcdefgh123" -d password=pw1'),
    'curl -H "Authorization: Bearer [hidden]" -d password=[hidden]',
  );
  assert.equal(safe('psql "$DATABASE_URL" token=$TOKEN'), 'psql "$DATABASE_URL" token=$TOKEN');
  assert.equal(safeUrl('https://me:pw@x.io/a?api_key=1&page=2#t'), 'https://x.io/a?api_key=hidden&page=2');
});
