#!/usr/bin/env node
// Asks for each URL as user A, user B, user A again and logged out, and looks for answers that reach the wrong person.
import {
  addSecret,
  cacheState,
  fromEnv,
  headersFromEnv,
  kb,
  print,
  readText,
  request,
  runMain,
  safeUrl,
  usageError,
  wholeNumber,
} from './lib.mjs';

const USAGE = `Usage: node cache-leak.mjs <url> [...] --user-a Cookie=USER_A_COOKIE --user-b Cookie=USER_B_COOKIE [options]

  --user-a H=NAME    header H of user A, value from environment variable NAME (repeatable; also Authorization=...)
  --user-b H=NAME    the same for user B. Use users of two different tenants
  --only-a NAME      variable with a text that only user A may see, such as the email address (repeatable)
  --only-b NAME      the same for user B
  --urls FILE        one URL per line. A line that starts with "public " marks a page that is the same for everyone
  --public URL       marks one URL as public (repeatable)
  --timeout MS       default 30000
  --json
Order per URL: A, B, A, logged out. GET only, redirects not followed. The logins go to every URL given: use one site. Pass --only-a and --only-b when a page
changes on each request: then equal bodies cannot show a leak, but the texts can. They also prove that each login
still works: many apps answer an ended login with a login page and status 200.
Result words: LEAK (seen), RISK (the headers allow it), CHECK (cannot tell), clear. A page that is not public is only clear with both texts. Exit code: 0 clear, 1 LEAK or RISK, 2 CHECK or not tested.`;

const CDN_HEADERS = [
  'cdn-cache-control',
  'cloudflare-cdn-cache-control',
  'vercel-cdn-cache-control',
  'surrogate-control',
  'netlify-cdn-cache-control',
];
const SHOWN = ['cache-control', ...CDN_HEADERS, 'vary', 'age', 'x-cache', 'cf-cache-status', 'x-vercel-cache', 'cache-status', 'expires'];

/** May a cache that serves many people store this answer? Returns the reason or null. */
export function sharedCacheReason(headers, sentAuthorization) {
  for (const name of CDN_HEADERS) {
    if (/\b(s-maxage|max-age)=[1-9]/i.test(headers[name] ?? '') && !/\b(private|no-store)\b/i.test(headers[name]))
      return `${name}: ${headers[name]}`;
  }
  const value = headers['cache-control'] ?? '';
  if (/\b(private|no-store)\b/i.test(value)) return null;
  if (/\bs-maxage=[1-9]/i.test(value) || (/\bpublic\b/i.test(value) && !/\b(max-age=0|no-cache)\b/i.test(value)))
    return `cache-control: ${value}`;
  // RFC 9111 protects only requests with Authorization, and must-revalidate lifts that. With a cookie, max-age alone is enough.
  const allowed = !sentAuthorization || /\bmust-revalidate\b/i.test(value);
  if (/\bmax-age=[1-9]/i.test(value) && !/\bs-maxage=0|\bno-cache\b/i.test(value) && allowed)
    return `cache-control: ${value} (no "private")`;
  if (!value && Date.parse(headers.expires) > Date.now() && !sentAuthorization) return 'an expires date and no cache-control';
  return null;
}

const LEVELS = ['LEAK', 'RISK', 'NOT TESTED', 'CHECK'];
const cookieNames = (r) => (r.headers['set-cookie'] ?? []).map((c) => c.split('=')[0]).join(', ');

/** `visits` holds the answers a1, b, a2 and out. Returns a list of { level, message }. */
export function judgeUrl({ a1, b, a2, out }, { isPublic = false, onlyA = [], onlyB = [], sentAuthorization = false } = {}) {
  const found = [],
    add = (level, message) => found.push({ level, message });
  const failed = Object.entries({ 'user A': a1, 'user B': b, 'user A again': a2, 'logged out': out }).filter(
    ([, r]) => r.error || r.status >= 500 || r.status === 429 || (isPublic && r.status >= 400),
  );
  if (failed.length)
    return [{ level: 'NOT TESTED', message: failed.map(([who, r]) => `${who}: ${r.error ?? `status ${r.status}`}`).join('; ') }];
  if (!isPublic) {
    const noLogin = [
      ['user A', a1],
      ['user B', b],
    ].filter(([, r]) => r.status >= 300);
    if (noLogin.length)
      return [
        {
          level: 'NOT TESTED',
          message: `${noLogin.map(([who, r]) => `${who} got status ${r.status}`).join(', ')}. The login may have ended, or this user has no such page`,
        },
      ];
  }

  const same = (x, y) => x.status === y.status && x.body.length > 0 && x.hash === y.hash;
  const has = (r, texts) => texts.some((text) => r.body.includes(text));
  if (has(b, onlyA)) add('LEAK', 'user B gets text that only user A may see');
  if (has(a1, onlyB) || has(a2, onlyB)) add('LEAK', 'user A gets text that only user B may see');
  if (has(out, [...onlyA, ...onlyB])) add('LEAK', 'a logged-out visitor gets text of a user');
  // Not signed in, unless the page holds the other user's text: that is a leak.
  const notProven = [
    ['A', a1, onlyA, onlyB],
    ['B', b, onlyB, onlyA],
  ].filter(([, r, own, other]) => !isPublic && own.length && !has(r, own) && !has(r, other));
  for (const [who] of notProven)
    add(
      'NOT TESTED',
      `the --only-${who.toLowerCase()} text is not in the page of user ${who}. The login may have ended, or this page does not show it`,
    );

  const allSame = same(a1, b) && same(b, out);
  const personal = !isPublic && !allSame;
  if (!isPublic) {
    if (allSame)
      add(
        'CHECK',
        'users A and B and a logged-out visitor get the same body. Right for a public page (then mark it public), a leak for any other page',
      );
    else {
      if (same(a1, b)) add('LEAK', 'users A and B get the same body, and a logged-out visitor does not');
      else if (same(a2, b)) add('LEAK', 'user A gets the body of user B after B asked');
      if (!same(a1, b)) {
        const asLoggedOut = [
          ['A', a1, onlyA],
          ['B', b, onlyB],
          ['A', a2, onlyA],
        ].filter(([, r]) => same(r, out));
        const signedIn = asLoggedOut.filter(([, r, own]) => has(r, own));
        if (signedIn.length) add('LEAK', 'a logged-out visitor gets the body of a user');
        else if (asLoggedOut.length && !notProven.length)
          add(
            'CHECK',
            `a logged-out visitor gets the same body as user ${asLoggedOut[0][0]}: a leak, or that login has ended. Pass --only-a and --only-b to know`,
          );
      }
    }
    if (!same(a1, a2) && !same(a2, b) && !(onlyA.length && onlyB.length))
      add('CHECK', 'the page changes on each request, so equal bodies cannot be found. Pass --only-a and --only-b');
  } else if (!same(a1, b) && same(a1, a2)) add('CHECK', 'marked public, but users A and B get different bodies');

  const visits = [
    ['user A', a1],
    ['user B', b],
    ['user A again', a2],
  ];
  const reason = visits.map(([, r]) => sharedCacheReason(r.headers, sentAuthorization)).find(Boolean);
  const varies = /\b(cookie|authorization)\b|\*/i.test(a1.headers.vary ?? '');
  if (personal && reason) {
    if (varies)
      add(
        'CHECK',
        `a personal answer may be stored by a shared cache (${reason}). "vary: ${a1.headers.vary}" splits it per user only in caches that follow Vary, and some CDNs do not`,
      );
    else add('RISK', `a personal answer may be stored by a shared cache (${reason}). Send "cache-control: private, no-store"`);
  } else if (personal && !a1.headers['cache-control']) add('CHECK', 'a personal answer has no cache-control. Send "private, no-store"');
  const hit = visits.find(([, r]) => cacheState(r.headers) === 'hit');
  if (personal && hit)
    add('CHECK', `${hit[0]} got a personal answer out of a shared cache. Make sure that its key holds the user or tenant`);
  for (const [who, r] of [...visits, ['logged out', out]]) {
    if (cookieNames(r) && sharedCacheReason(r.headers, sentAuthorization && who !== 'logged out')) {
      add(
        'RISK',
        `${who}: Set-Cookie (${cookieNames(r)}) on an answer that a shared cache may store. The next visitor can get that cookie`,
      );
      break;
    }
  }
  if (!isPublic && !found.length && !(onlyA.length && onlyB.length))
    add('CHECK', 'no leak seen, but nothing proves that both logins worked. Pass --only-a and --only-b');
  return found.sort((x, y) => LEVELS.indexOf(x.level) - LEVELS.indexOf(y.level));
}

export async function visit(url, users, timeout) {
  const ask = (headers) => request(url, { headers, timeout });
  // One after the other: B must come after A's answer had the chance to be stored, and A must come after B's.
  return { a1: await ask(users.a), b: await ask(users.b), a2: await ask(users.a), out: await ask({}) };
}

const names = { type: 'string', multiple: true };
runMain(
  import.meta.url,
  USAGE,
  {
    'user-a': names,
    'user-b': names,
    'only-a': names,
    'only-b': names,
    public: names,
    urls: { type: 'string' },
    timeout: { type: 'string', default: '30000' },
    json: { type: 'boolean' },
  },
  async (values, urls) => {
    const targets = new Map(urls.map((url) => [url, false]));
    for (const line of values.urls ? readText(values.urls).split(/\r?\n/) : []) {
      const [, mark, url] = /^\s*(public\s+)?(https?:\/\/\S+)/.exec(line) ?? [];
      if (url) targets.set(url, Boolean(mark));
      else if (line.trim() && !line.trim().startsWith('#')) throw usageError(`--urls: cannot read the line "${line.trim().slice(0, 40)}"`);
    }
    for (const url of values.public ?? []) targets.set(url, true);
    if (!targets.size || !values['user-a'] || !values['user-b']) throw usageError('give at least one URL, --user-a and --user-b');
    for (const url of targets.keys()) if (!/^https?:\/\//.test(url)) throw usageError('every URL must start with http:// or https://');
    const users = { a: headersFromEnv(values['user-a']), b: headersFromEnv(values['user-b']) };
    // The same login twice would make every page look like a leak, or hide one.
    if (JSON.stringify(users.a) === JSON.stringify(users.b))
      throw new Error('user A and user B have the same header values. Use two different logins');
    const texts = (list = []) =>
      list.map((name) => {
        const text = fromEnv(name);
        addSecret(text);
        return text;
      });
    const options = { onlyA: texts(values['only-a']), onlyB: texts(values['only-b']), sentAuthorization: 'authorization' in users.a };
    const timeout = wholeNumber(values.timeout, '--timeout', 1),
      results = [];

    for (const [url, isPublic] of targets) {
      const visits = await visit(url, users, timeout),
        findings = judgeUrl(visits, { ...options, isPublic });
      const seen = Object.fromEntries(
        Object.entries(visits).map(([who, r]) => [
          who,
          {
            status: r.status,
            bodyBytes: r.body.length,
            hash: r.hash,
            headers: Object.fromEntries(SHOWN.filter((h) => r.headers[h]).map((h) => [h, r.headers[h]])),
          },
        ]),
      );
      results.push({ url: safeUrl(url), public: isPublic, findings, visits: seen });
      if (values.json) continue;
      print(`${findings.length ? findings[0].level : 'clear'}  ${safeUrl(url)}${isPublic ? ' (public)' : ''}`);
      findings.forEach((f) => print(`  ${f.level}: ${f.message}`));
      const line = (label, r) =>
        `  ${label.padEnd(11)} ${r.status} ${kb(r.bodyBytes).padStart(8)}  ${r.hash}  ${Object.entries(r.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join(' | ')}`;
      if (findings.length)
        print([line('A', seen.a1), line('B', seen.b), line('A again', seen.a2), line('logged out', seen.out)].join('\n'));
    }
    const levels = results.flatMap((r) => r.findings.map((f) => f.level)),
      number = (level) => results.filter((r) => r.findings.some((f) => f.level === level)).length;
    if (values.json) print(JSON.stringify({ tool: 'cache-leak', results }, null, 1));
    else
      print(
        `\n${results.length} URLs: ${LEVELS.map((level) => `${number(level)} ${level}`).join(', ')}. This tests one server or CDN location, now, with these two users.`,
      );
    if (levels.some((level) => level === 'LEAK' || level === 'RISK')) return 1;
    return levels.length ? 2 : 0; // CHECK and NOT TESTED are no answer, so they do not pass
  },
);
