import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { sharedCacheReason } from '../skills/vibe-performance/scripts/cache-leak.mjs';
import { run } from './helpers/run.mjs';
import { serve } from './helpers/servers.mjs';

const env = { A_COOKIE: 'sid=alpha-secret', B_COOKIE: 'sid=bravo-secret', A_TEXT: 'anna@alpha.test', B_TEXT: 'ben@bravo.test' };
const mail = { 'sid=alpha-secret': env.A_TEXT, 'sid=bravo-secret': env.B_TEXT };
const texts = ['--only-a', 'A_TEXT', '--only-b', 'B_TEXT'];
const users = ['--user-a', 'Cookie=A_COOKIE', '--user-b', 'Cookie=B_COOKIE'];

// Each path is one kind of app. `stored` plays the shared cache.
let server,
  stored,
  order,
  n = 0;
const personal = (who) => (who ? `orders of ${who}` : 'log in first');
const pages = {
  '/good': (who) => ({ body: personal(who), headers: { 'cache-control': 'private, no-store' } }),
  '/denied': (who) => ({ status: who ? 200 : 401, body: personal(who), headers: { 'cache-control': 'private, no-store' } }),
  '/cached-for-all': (who) => {
    stored.first ??= personal(who);
    return { body: who ? stored.first : 'log in first', headers: { 'cache-control': 'private' } };
  },
  '/cached-logged-out': (who) => {
    if (who) stored.last = personal(who);
    return { body: stored.last, headers: { 'cache-control': 'private' } };
  },
  '/late': (who) => {
    const turn = (stored.late = (stored.late ?? 0) + 1);
    return { body: turn === 3 ? personal(env.B_TEXT) : personal(who), headers: { 'cache-control': 'private' } };
  },
  '/public-header': (who) => ({ body: personal(who), headers: { 'cache-control': 'public, max-age=60' } }),
  '/cdn-header': (who) => ({ body: personal(who), headers: { 'cache-control': 'no-cache', 'cdn-cache-control': 'max-age=60' } }),
  '/vary': (who) => ({ body: personal(who), headers: { 'cache-control': 'max-age=60', vary: 'Cookie' } }),
  '/set-cookie': () => ({
    body: 'home',
    headers: { 'cache-control': 'public, s-maxage=60', 'set-cookie': 'sid=fresh-session-value; Path=/' },
  }),
  '/home': () => ({ body: 'home', headers: { 'cache-control': 'public, s-maxage=60' } }),
  '/hit': (who) => ({ body: personal(who), headers: { 'cache-control': 'private', 'x-cache': 'HIT' } }),
  '/nonce': (who) => ({ body: `${n++} ${personal(who)}`, headers: { 'cache-control': 'private' } }),
  '/nonce-leak': (who) => {
    stored.first ??= personal(who);
    return { body: `${n++} ${stored.first}`, headers: { 'cache-control': 'private' } };
  },
  '/ended': () => ({ status: 302, body: '', headers: { location: '/login' } }),
  '/down': () => ({ status: 503, body: 'x', headers: {} }),
  // The login of B has ended, and the app answers with a login page and status 200.
  '/b-ended': (who) => ({ body: who === env.A_TEXT ? personal(who) : 'log in first', headers: { 'cache-control': 'private, no-store' } }),
  '/b-ended-nonce': (who) => ({
    body: who === env.A_TEXT ? personal(who) : `log in first ${n++}`,
    headers: { 'cache-control': 'private, no-store' },
  }),
  '/b-limited': (who) => ({
    status: who === env.B_TEXT ? 429 : 200,
    body: personal(who),
    headers: { 'cache-control': 'private, no-store' },
  }),
  '/refused': () => ({ status: 400, body: 'bad request', headers: {} }),
  '/gone': () => ({ status: 404, body: 'not found', headers: {} }),
};
before(async () => {
  server = await serve((req, res) => {
    const url = new URL(req.url, 'http://x');
    order.push(req.headers.cookie ?? 'none');
    const { status = 200, body, headers } = pages[url.pathname](mail[req.headers.cookie]);
    res.writeHead(status, headers);
    res.end(body);
  });
});
after(() => server.stop());
const check = async (page, ...extra) => {
  stored = {};
  order = [];
  return run('cache-leak.mjs', [`${server.url}${page}`, ...users, ...extra], { env });
};

// prettier-ignore
const table = [
  ['/good', 0, /^clear /, texts], ['/denied', 0, /^clear /, texts],
  ['/good', 2, /CHECK: no leak seen, but nothing proves that both logins worked/],
  ['/b-ended-nonce', 2, /CHECK: no leak seen, but nothing proves/], ['/refused', 2, /NOT TESTED: user A got status 400/],
  ['/cached-for-all', 1, /LEAK: users A and B get the same body/],
  ['/cached-logged-out', 2, /CHECK: a logged-out visitor gets the same body as user A: a leak, or that login has ended/],
  ['/b-ended', 2, /CHECK: a logged-out visitor gets the same body as user B/], ['/b-limited', 2, /NOT TESTED: user B: status 429/],
  ['/late', 1, /LEAK: user A gets the body of user B after B asked/],
  ['/public-header', 1, /RISK: a personal answer may be stored by a shared cache \(cache-control: public/],
  ['/cdn-header', 1, /RISK: .*cdn-cache-control: max-age=60/],
  ['/vary', 2, /CHECK: .*vary: Cookie/],
  ['/set-cookie', 1, /RISK: user A: Set-Cookie \(sid\)/],
  ['/home', 2, /CHECK: users A and B and a logged-out visitor get the same body/],
  ['/hit', 2, /CHECK: user A got a personal answer out of a shared cache/],
  ['/nonce', 2, /CHECK: the page changes on each request/],
  ['/ended', 2, /NOT TESTED: user A got status 302/], ['/down', 2, /NOT TESTED: .*503/],
];
for (const [page, code, output, extra = []] of table) {
  test(`${page} -> exit ${code}`, async () => {
    const r = await check(page, ...extra);
    assert.match(r.stdout, output);
    assert.equal(r.code, code, r.all);
    assert.doesNotMatch(r.all, /alpha-secret|bravo-secret|fresh-session-value/, 'no secret is printed');
  });
}

test('the order is A, B, A, logged out', async () => {
  await check('/good');
  assert.deepEqual(order, ['sid=alpha-secret', 'sid=bravo-secret', 'sid=alpha-secret', 'none']);
});

test('texts of one user find a leak in a page that changes each time, and leave a correct page alone', async () => {
  const leak = await check('/nonce-leak', ...texts);
  assert.equal(leak.code, 1);
  assert.match(leak.stdout, /LEAK: user B gets text that only user A may see/);
  assert.match(leak.stdout, /LEAK: a logged-out visitor gets text of a user/);
  assert.doesNotMatch(leak.all, /anna@alpha|ben@bravo/);
  const good = await check('/nonce', ...texts);
  assert.equal(good.code, 0);
  assert.match(good.stdout, /^clear /);
});

test('with the texts of both users, a leak to a logged-out visitor is certain, and an ended login is not "clear"', async () => {
  const leak = await check('/cached-logged-out', ...texts);
  assert.equal(leak.code, 1);
  assert.match(leak.stdout, /LEAK: a logged-out visitor gets the body of a user/);
  for (const page of ['/b-ended', '/b-ended-nonce']) {
    const ended = await check(page, ...texts);
    assert.equal(ended.code, 2, ended.all);
    assert.match(ended.stdout, /NOT TESTED: the --only-b text is not in the page of user B/);
    assert.doesNotMatch(ended.stdout, /LEAK:/);
  }
});

test('a public page that does not exist is not "clear"', async () => {
  const r = await run('cache-leak.mjs', ['--public', `${server.url}/gone`, ...users], { env });
  assert.match(r.stdout, /NOT TESTED: .*404/);
  assert.equal(r.code, 2);
});

test('a page marked public is clear', async () => {
  stored = {};
  order = [];
  const r = await run('cache-leak.mjs', ['--public', `${server.url}/home`, ...users], { env });
  assert.match(r.stdout, /^clear /);
  assert.equal(r.code, 0);
});

test('the same login twice, or a missing variable, is refused', async () => {
  assert.equal(
    (await run('cache-leak.mjs', [`${server.url}/good`, '--user-a', 'Cookie=A_COOKIE', '--user-b', 'Cookie=A_COOKIE'], { env })).code,
    2,
  );
  const r = await run('cache-leak.mjs', [`${server.url}/good`, ...users], { env: { A_COOKIE: '', B_COOKIE: '' } });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /A_COOKIE is not set/);
});

test('cache headers: cookie and Authorization requests follow different rules', () => {
  const cc = (value, extra) => ({ 'cache-control': value, ...extra });
  assert.ok(sharedCacheReason(cc('max-age=60'), false));
  assert.equal(sharedCacheReason(cc('max-age=60'), true), null);
  assert.ok(sharedCacheReason(cc('max-age=60, must-revalidate'), true));
  assert.ok(sharedCacheReason(cc('s-maxage=60'), true));
  for (const value of ['private, max-age=60', 'no-store', 'public, max-age=0, must-revalidate', 'no-cache', 'max-age=60, s-maxage=0'])
    assert.equal(sharedCacheReason(cc(value), false), null, value);
});
