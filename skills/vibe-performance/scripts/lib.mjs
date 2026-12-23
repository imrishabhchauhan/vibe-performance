// Shared helpers for the scripts in this folder. Node 22 or later, no dependencies.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';

// ---------- command line ----------

const isMain = (metaUrl) => process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(metaUrl);

/** Runs `main(values, positionals)` when the file is started directly. Exit code 2 means "could not measure". */
export async function runMain(metaUrl, usage, options, main) {
  if (!isMain(metaUrl)) return;
  try {
    const { values, positionals } = parseArgs({ options: { ...options, help: { type: 'boolean', short: 'h' } }, allowPositionals: true });
    if (values.help) return console.log(usage);
    process.exitCode = (await main(values, positionals)) ?? 0;
  } catch (error) {
    console.error(`error: ${safe(error.message)}`);
    if (error.code?.startsWith?.('ERR_PARSE_ARGS') || error.showUsage) console.error(`\n${usage}`);
    process.exitCode = 2;
  }
}

export function usageError(message) {
  return Object.assign(new Error(message), { showUsage: true });
}

export function wholeNumber(value, name, min = 0) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw usageError(`${name} must be a whole number of ${min} or more`);
  return n;
}

/** Reads JSON or SQL text. Windows PowerShell 5 writes `>` files as UTF-16, so the byte order mark decides. */
export function readText(file) {
  const raw = file === '-' ? fs.readFileSync(0) : fs.readFileSync(file);
  const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
  return text.replace(/^\uFEFF/, '');
}

// ---------- secrets ----------

const secrets = new Set();

export function addSecret(value) {
  // Of `sid=abc; theme=dark` the values are secret. The names are not: hiding them would garble the report.
  const parts = value.split(/;\s*|\s+/).map((part) => part.replace(/^[\w.$-]+=(?=[^=])/, ''));
  for (const part of [value, ...parts]) if (part.length >= 6) secrets.add(part);
}

/** Removes known secret values, and what looks like a password or token, from any text before it is printed. */
export function safe(text) {
  let out = String(text);
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) out = out.replaceAll(secret, '[hidden]');
  return out
    .replace(/(\/\/)[^/\s:@]*:[^/\s@]*@/g, '$1[hidden]@')
    .replace(/\b(bearer|basic) [\w.~+/=-]{8,}/gi, '$1 [hidden]')
    .replace(/((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)[^\s"'&$%\\]+/gi, '$1[hidden]');
}

export const print = (text = '') => console.log(safe(text));

/** Reads one value by the NAME of its environment variable. The value never appears in a message. */
export function fromEnv(name) {
  const value = process.env[name];
  // Somebody may give the secret itself instead of a name, so only a usual name is repeated.
  if (!value)
    throw new Error(
      /^[A-Z][A-Z0-9_]*$/.test(name)
        ? `environment variable ${name} is not set or empty`
        : 'a variable is not set. Give the NAME of an environment variable, not the value',
    );
  addSecret(value);
  return value;
}

/** Turns ["Cookie=USER_A_COOKIE"] into { cookie: <value of USER_A_COOKIE> }. */
export function headersFromEnv(pairs = []) {
  return Object.fromEntries(
    pairs.map((pair) => {
      const [, header, name] = /^([\w-]+)=([A-Za-z_]\w*)$/.exec(pair) ?? [];
      if (!name)
        throw usageError(
          'headers are given as Header-Name=ENV_NAME, for example Cookie=USER_A_COOKIE (the name of the variable, not its value)',
        );
      return [header.toLowerCase(), fromEnv(name)];
    }),
  );
}

/** A URL that can be printed: no user info, no fragment, no values of secret-looking query names. */
export function safeUrl(input) {
  const url = new URL(input);
  url.username = url.password = url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/key|token|secret|sig|pass|auth|code|session|credential/i.test(key)) url.searchParams.set(key, 'hidden');
  }
  return url.href;
}

// ---------- requests ----------

const unpack = { gzip: zlib.gunzipSync, br: zlib.brotliDecompressSync, deflate: zlib.inflateSync };

export const shortHash = (data) => createHash('sha256').update(data).digest('hex').slice(0, 12);

/** One HTTP/1.1 request, redirects not followed. Resolves always: a failure is in `error`. Times are in ms. */
export function request(target, { method = 'GET', headers = {}, body, agent, timeout = 30_000 } = {}) {
  const url = new URL(target);
  return new Promise((resolve) => {
    const start = performance.now();
    const since = () => performance.now() - start;
    const r = { status: 0, headers: {}, reused: false, connect: null, firstByte: null, total: null, bytes: 0, error: null };
    const chunks = [];
    const finish = (error) => {
      clearTimeout(timer);
      r.total ??= since();
      if (error) r.error = error.code ?? error.message;
      const raw = Buffer.concat(chunks);
      r.bytes = raw.length;
      try {
        r.body = raw.length && unpack[r.headers['content-encoding']] ? unpack[r.headers['content-encoding']](raw) : raw;
      } catch {
        r.body = raw;
        r.error ??= 'body could not be decompressed';
      }
      r.hash = shortHash(r.body);
      resolve(r);
    };
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method,
      agent,
      headers: { 'accept-encoding': 'gzip, br', accept: '*/*', 'user-agent': 'vibe-performance', ...headers },
    });
    const timer = setTimeout(() => req.destroy(new Error(`no complete answer in ${timeout} ms`)), timeout);
    req.on('socket', (socket) => {
      if (socket.connecting)
        socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
          r.connect = since();
        });
    });
    req.on('response', (res) => {
      Object.assign(r, { firstByte: since(), status: res.statusCode, headers: res.headers, reused: req.reusedSocket });
      res.on('error', () => {}); // the 'close' handler below reports it
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        r.total = since();
      });
      res.on('close', () => finish(res.complete ? null : (res.errored ?? new Error('answer was cut off'))));
    });
    req.on('error', (error) => {
      if (!r.status) finish(error);
    });
    req.end(body);
  });
}

/** 'hit' or 'miss' when a cache in front of the app says so, else null. */
export function cacheState(headers) {
  const words = [
    'cf-cache-status',
    'x-vercel-cache',
    'x-cache',
    'x-cache-status',
    'x-proxy-cache',
    'x-nextjs-cache',
    'cache-status',
    'cdn-cache',
  ]
    .map((name) => headers[name])
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (Number(headers.age) > 0 || /\b(hit|stale|updating|revalidated|prerender)\b/.test(words)) return 'hit';
  return words ? 'miss' : null;
}

/** Ends a process this script started, with its children. Never looks a process up by name. */
export function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  else
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
}

// ---------- numbers ----------

const ascending = (values) => Float64Array.from(values).sort();

function quantile(sorted, q) {
  const at = (sorted.length - 1) * q,
    low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

export const median = (values) => quantile(ascending(values), 0.5);

// 1 - 0.95^59 and 1 - 0.99^299 are both just over 95%: the chance that at least one sample lies beyond the real percentile.
export const NEEDED = { p95: 59, p99: 299 };

export function summarize(values) {
  if (!values.length) return { n: 0 };
  const s = ascending(values),
    rank = (p) => s[Math.ceil(p * s.length) - 1];
  return {
    n: s.length,
    median: quantile(s, 0.5),
    min: s[0],
    max: s.at(-1),
    p25: quantile(s, 0.25),
    p75: quantile(s, 0.75),
    p95: s.length >= NEEDED.p95 ? rank(0.95) : null,
    p99: s.length >= NEEDED.p99 ? rank(0.99) : null,
  };
}

/** Repeatable random numbers (mulberry32), so the same samples always give the same verdict. */
export function seededRandom(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- words ----------

export const ms = (v) =>
  v == null
    ? '-'
    : v === 0
      ? '0 ms'
      : v >= 10_000
        ? `${(v / 1000).toFixed(1)} s`
        : `${v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)} ms`;
export function kb(bytes) {
  const [size, unit] =
    bytes < 1000 ? [bytes, 'B'] : bytes < 1e6 ? [bytes / 1e3, 'kB'] : bytes < 1e9 ? [bytes / 1e6, 'MB'] : [bytes / 1e9, 'GB'];
  return `${unit === 'B' ? Math.round(size) : size.toFixed(size < 100 ? 1 : 0)} ${unit}`;
}
export const percent = (share, digits = 1) => `${share > 0 ? '+' : ''}${(share * 100).toFixed(digits)}%`;

export function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => String(row[i]).length)));
  return rows
    .map((row) =>
      row
        .map((cell, i) => String(cell).padEnd(widths[i]))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}
