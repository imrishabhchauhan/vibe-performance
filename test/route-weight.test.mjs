import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import { checkBudget, findBrowser, longestChain, siteOf, unusedByScript } from '../skills/vibe-performance/scripts/route-weight.mjs';
import { run } from './helpers/run.mjs';
import { serve } from './helpers/servers.mjs';

const browser = findBrowser();
// In CI a missing browser must fail: skipped tests would look like passed ones.
if (!browser && process.env.CI) throw new Error('no browser is installed');
const needsBrowser = { skip: browser ? false : 'no Chrome, Edge, Chromium or Brave is installed' };
const random = (size) => {
  let s = 7;
  return Buffer.from(
    Array.from({ length: size }, () => {
      s = (s * 1103515245 + 12345) % 2147483648;
      return 33 + ((s >> 8) % 90);
    }),
  )
    .toString()
    .replace(/[`\\$*/]/g, 'x');
};

// app.js: a small part runs, a large function never does. It loads later.js, which loads last.js.
const appJs = `const s=document.createElement('script');s.src='/later.js';document.head.append(s);const end=performance.now()+120;while(performance.now()<end);\nfunction neverCalled(){return \`${random(60_000)}\`}`;
const png = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  ...(() => {
    const crc = (b) => {
      const o = Buffer.alloc(4);
      o.writeUInt32BE(zlib.crc32(b));
      return o;
    };
    const chunk = (type, data) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type), data]);
      return Buffer.concat([len, body, crc(body)]);
    };
    const size = 300,
      header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header.set([8, 2, 0, 0, 0], 8);
    let s = 3;
    const pixels = Buffer.alloc(size * (size * 3 + 1));
    for (let i = 0; i < pixels.length; i++) {
      s = (s * 1103515245 + 12345) % 2147483648;
      pixels[i] = i % (size * 3 + 1) ? (s >> 12) & 255 : 0;
    }
    return [chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))];
  })(),
]);

let server, other, seen, home;
before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-test-'));
  seen = [];
  other = await serve((req, res) => {
    seen.push([req.url, req.headers.cookie]);
    res.writeHead(200, { 'content-type': req.url === '/frame' ? 'text/html' : 'text/javascript' });
    res.end(req.url === '/frame' ? '<script src="/in-frame.js"></script>' : `/*${random(20_000)}*/`);
  });
  server = await serve((req, res) => {
    const files = {
      '/good': ['text/html', '<!doctype html><title>x</title><h1>Hello</h1>'],
      '/bad': [
        'text/html',
        `<!doctype html><meta name=viewport content='width=device-width'><title>x</title><link rel=stylesheet href=/a.css><body style="margin:0"><div id=late></div><img id=hero src=/hero.png width=300 height=300><script src=/app.js></script><script src=${other.url}/tag.js></script><iframe src=${other.url}/frame></iframe><script>setTimeout(()=>{late.style.height='200px'},400)</script>`,
      ],
      '/broken': ['text/html', '<!doctype html><title>x</title><h1>Hello</h1><script src=/not-there.js></script>'],
      '/a.css': ['text/css', `h1{color:red}/*${random(5000)}*/`],
      '/app.js': ['text/javascript', appJs],
      '/later.js': ['text/javascript', "const l=document.createElement('script');l.src='/last.js';document.head.append(l)"],
      '/last.js': ['text/javascript', '1'],
      '/hero.png': ['image/png', png],
    };
    if (req.url === '/login') {
      res.writeHead(302, { location: '/good' });
      return res.end();
    }
    if (!files[req.url]) {
      res.writeHead(500);
      return res.end('no');
    }
    const [type, body] = files[req.url],
      packed = type === 'image/png' ? Buffer.from(body) : zlib.gzipSync(body);
    setTimeout(
      () => {
        res.writeHead(200, { 'content-type': type, ...(type === 'image/png' ? {} : { 'content-encoding': 'gzip' }) });
        res.end(packed);
      },
      req.url === '/hero.png' ? 300 : 0,
    );
  });
});
after(async () => {
  await server?.stop();
  await other?.stop();
  fs.rmSync(home, { recursive: true, force: true });
});

const local = (p) => `http://localhost:${server.port}${p}`; // "localhost" and "127.0.0.1" count as two sites
const leftovers = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('vibe-route-weight-'));
const quick = ['--runs', '1', '--network', 'none', '--cpu', '1'];

test('a heavy page: bytes, third party, unused code, LCP parts, shift and chain', needsBrowser, async () => {
  const before = leftovers(),
    { code, stdout, stderr } = await run('route-weight.mjs', [local('/bad'), ...quick, '--json', '--cookie-env', 'PAGE_COOKIE'], {
      env: { PAGE_COOKIE: 'sid=very-secret-value' },
    });
  assert.equal(code, 0, stderr);
  const r = JSON.parse(stdout),
    gzip = (text) => zlib.gzipSync(text).length;
  const near = (value, expected, slack) =>
    assert.ok(value >= expected && value <= expected + slack, `${value} should be ${expected} plus headers`);
  near(r.kinds.image, png.length, 600);
  near(r.kinds.css, gzip(`h1{color:red}/*${random(5000)}*/`), 600);
  near(r.thirdParty, 40_008, 2500); // tag.js plus the script inside the frame of the other site
  assert.ok(seen.some(([url]) => url === '/in-frame.js'));
  assert.ok(
    seen.every(([, cookie]) => !cookie),
    'the cookie must not go to the other host',
  );
  assert.ok(!stdout.includes('very-secret-value'));
  const app = r.unusedJs.files.find((f) => f.url.endsWith('/app.js'));
  assert.ok(app.share > 0.95, `unused share ${app.share}`);
  assert.equal(r.lcpDetail.element, 'img#hero');
  const parts = Object.values(r.lcpDetail.parts);
  assert.ok(Math.abs(parts.reduce((a, b) => a + b) - r.lcpDetail.time) < 1, 'the four parts add up to the LCP');
  assert.ok(r.lcpDetail.parts['load time'] >= 290, `the slow image is in "load time": ${JSON.stringify(r.lcpDetail.parts)}`);
  assert.ok(r.cls > 0.05, `CLS ${r.cls}`);
  assert.ok(r.longTasks >= 1 && r.longest >= 115, `longest task ${r.longest}`);
  assert.deepEqual(
    r.chain.map((c) => new URL(c.url).pathname),
    ['/bad', '/app.js', '/later.js', '/last.js'],
  );
  assert.deepEqual(leftovers(), before, 'the temporary profile is removed');
});

test('a light page passes the budget that the heavy page breaks', needsBrowser, async () => {
  const budget = path.join(home, 'budget.json');
  fs.writeFileSync(budget, JSON.stringify({ jsKB: 20, thirdPartyKB: 0, cls: 0.05, requests: 5 }));
  const good = await run('route-weight.mjs', [local('/good'), ...quick, '--budget', budget]);
  assert.equal(good.code, 0, good.all);
  assert.match(good.stdout, /CPU 1x slower, network none/);
  const bad = await run('route-weight.mjs', [local('/bad'), ...quick, '--budget', budget]);
  assert.equal(bad.code, 1, bad.all);
  assert.match(bad.stdout, /BROKEN\s+jsKB/);
});

test('a budget does not pass when a script of the page did not load', needsBrowser, async () => {
  const budget = path.join(home, 'broken.json');
  fs.writeFileSync(budget, JSON.stringify({ jsKB: 20 }));
  const r = await run('route-weight.mjs', [local('/broken'), ...quick, '--budget', budget]);
  assert.equal(r.code, 2, r.all);
  assert.match(r.stderr, /not-there\.js did not load/);
});

test('an error page is not measured, a redirect is named', needsBrowser, async () => {
  const error = await run('route-weight.mjs', [local('/missing'), ...quick]);
  assert.equal(error.code, 2);
  assert.match(error.stderr, /status 500/);
  assert.match((await run('route-weight.mjs', [local('/login'), ...quick])).stdout, /page measured is .*\/good/);
});

test('the slow network is really applied', needsBrowser, async () => {
  const r = JSON.parse((await run('route-weight.mjs', [local('/good'), '--runs', '1', '--json'])).stdout);
  assert.ok(r.lcp > 560, `LCP ${r.lcp} must hold the 562 ms delay`);
});

test('a budget with a wrong name is refused, a missing value is not a pass', () => {
  const r = { kinds: { js: 5000 }, unusedJs: { share: 0 }, lcp: null };
  assert.throws(() => checkBudget(r, { jsKb: 10 }), /cannot use jsKb/);
  assert.throws(() => checkBudget(r, {}), /empty/);
  assert.equal(checkBudget(r, { lcpMs: 2500 })[0].ok, false);
  assert.equal(checkBudget(r, { jsKB: 5 })[0].ok, true);
  assert.equal(checkBudget(r, { jsKB: 4 })[0].ok, false);
});

test('small parts: site names, coverage ranges, chains', () => {
  assert.equal(siteOf('cdn.shop.example.com'), 'example.com');
  assert.equal(siteOf('www.shop.co.uk'), 'shop.co.uk');
  assert.notEqual(siteOf('a.github.io'), siteOf('b.github.io'));
  assert.equal(siteOf('127.0.0.1'), '127.0.0.1');
  const range = (startOffset, endOffset, count) => ({ startOffset, endOffset, count });
  const [[, script]] = unusedByScript([
    {
      url: 'http://x/a.js',
      functions: [{ ranges: [range(0, 100, 1)] }, { ranges: [range(10, 60, 0)] }, { ranges: [range(70, 90, 1), range(80, 85, 0)] }],
    },
  ]);
  assert.deepEqual(script, { size: 100, unused: 55 });
  const file = (name, start, by) => ({ url: `http://x${name}`, start, end: start + 1, initiator: { url: by && `http://x${by}` } });
  assert.equal(
    longestChain([file('/', 0), file('/a', 1, '/'), file('/b', 2, '/a'), file('/c', 1, '/')])
      .map((c) => new URL(c.url).pathname)
      .join(' '),
    '/ /a /b',
  );
});
