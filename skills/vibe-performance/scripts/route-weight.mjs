#!/usr/bin/env node
// Loads one page in an installed Chromium browser and reports what the browser really got: bytes, long tasks, LCP, CLS, request chain.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fromEnv, kb, killTree, median, ms, print, readText, runMain, safeUrl, table, usageError, wholeNumber } from './lib.mjs';

// Delay in ms, download and upload in kbit/s: the numbers behind "Slow 4G" and "Fast 4G" in DevTools.
const NETWORKS = { 'slow-4g': [562.5, 1440, 675], 'fast-4g': [165, 8100, 1350], none: null };
const BUDGETS = {
  jsKB: (r) => r.kinds.js / 1000,
  cssKB: (r) => r.kinds.css / 1000,
  fontKB: (r) => r.kinds.font / 1000,
  imageKB: (r) => r.kinds.image / 1000,
  totalKB: (r) => r.total / 1000,
  thirdPartyKB: (r) => r.thirdParty / 1000,
  requests: (r) => r.requests,
  unusedJsPercent: (r) => r.unusedJs.share * 100,
  longTasks: (r) => r.longTasks,
  blockingMs: (r) => r.blocking,
  lcpMs: (r) => r.lcp,
  cls: (r) => r.cls,
};
const USAGE = `Usage: node route-weight.mjs <url> [options]

  --budget FILE         JSON with limits, exit code 1 when one is broken. Names: ${Object.keys(BUDGETS).join(', ')}
  --runs N              timed loads, each with an empty cache (default 3, the median counts)
  --network NAME        ${Object.keys(NETWORKS).join(', ')} (default slow-4g)
  --cpu N               slow the processor N times (default 4)
  --desktop             1350 x 940 screen (default: phone, 412 x 823)
  --cookie-env NAME     variable with "a=1; b=2". Sent only to the host of the page
  --first-party HOST    another host that is yours, for example your CDN (repeatable)
  --browser FILE        default: CHROME_PATH, then Chrome, Edge, Chromium or Brave in the usual places
  --no-sandbox          only for containers that run as root
  --timeout MS          per load (default 60000)
  --json
Exit code: 0 measured, 1 budget broken, 2 could not measure.`;

// ---------- browser ----------

const PROFILE = 'vibe-route-weight-';

export function findBrowser(given) {
  if (given) {
    if (fs.existsSync(given)) return given;
    throw new Error(`no browser at ${given}`);
  }
  const env = process.env,
    home = os.homedir();
  const places =
    {
      win32: [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
        .filter(Boolean)
        .flatMap((root) =>
          [
            'Google/Chrome/Application/chrome.exe',
            'Microsoft/Edge/Application/msedge.exe',
            'Chromium/Application/chrome.exe',
            'BraveSoftware/Brave-Browser/Application/brave.exe',
          ].map((p) => path.join(root, p)),
        ),
      darwin: ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Brave Browser'].flatMap((app) =>
        ['/', home].map((root) => path.join(root, `Applications/${app}.app/Contents/MacOS/${app}`)),
      ),
    }[process.platform] ??
    (env.PATH ?? '')
      .split(':')
      .flatMap((dir) =>
        ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'].map((name) =>
          path.join(dir, name),
        ),
      );
  return [env.CHROME_PATH, ...places].find((file) => file && fs.existsSync(file)) ?? null;
}

/** Starts a browser with its own empty profile and a free port, and returns { send, on, close }. */
export async function openBrowser(file, { noSandbox = false } = {}) {
  // A run that was killed hard cannot clean up, so old profiles of this script go first.
  for (const name of fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(PROFILE))) {
    const old = path.join(os.tmpdir(), name);
    try {
      if (Date.now() - fs.statSync(old).mtimeMs > 3_600_000) fs.rmSync(old, { recursive: true, force: true });
    } catch {
      /* in use or gone */
    }
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE));
  const child = spawn(
    file,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--mute-audio',
      ...(noSandbox ? ['--no-sandbox'] : []),
      'about:blank',
    ],
    { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true },
  );
  let failed = null;
  child.on('error', (error) => {
    failed = error;
  });
  const removeProfile = () => {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      console.error(`warning: could not remove ${profile}`);
    }
  };
  // Runs also when the script is stopped halfway: only this child is ended, never a browser found by name.
  const cleanUp = () => {
    killTree(child);
    removeProfile();
  };
  const onSignal = () => process.exit(130);
  process.once('exit', cleanUp);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, onSignal);

  const portFile = path.join(profile, 'DevToolsActivePort'),
    giveUp = Date.now() + 30_000;
  let port, socketPath;
  while (!socketPath) {
    if (failed || child.exitCode !== null)
      throw new Error(`the browser did not start (${failed?.message ?? `exit code ${child.exitCode}`})`);
    if (Date.now() > giveUp) throw new Error('the browser did not open its DevTools port in 30 s');
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (fs.existsSync(portFile)) [port, socketPath] = fs.readFileSync(portFile, 'utf8').split('\n');
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}${socketPath}`),
    waiting = new Map(),
    listeners = new Set();
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('could not connect to the browser'));
  });
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data),
      call = waiting.get(message.id);
    if (!call) return listeners.forEach((listen) => listen(message));
    waiting.delete(message.id);
    message.error ? call.reject(new Error(`${call.method}: ${message.error.message}`)) : call.resolve(message.result);
  };
  socket.onclose = () => waiting.forEach((call) => call.reject(new Error('the browser closed')));
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, { method, resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const close = async () => {
    const gone = new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      child.once('exit', resolve);
    });
    send('Browser.close').catch(() => {});
    await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
    process.removeListener('exit', cleanUp);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(signal, onSignal);
    socket.close();
    cleanUp();
  };
  return {
    send,
    on: (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    close,
    profile,
    pid: child.pid,
  };
}

// ---------- one page load ----------

/* Runs in the page before its own scripts. */
function observePage() {
  const seen = (globalThis.__routeWeight = { lcp: null, tasks: [], shifts: [], frames: [] });
  performance.setResourceTimingBufferSize(5000); // the default stops at 250 files
  const watch = (type, take) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach(take)).observe({ type, buffered: true });
    } catch {
      /* not in this browser */
    }
  };
  watch('largest-contentful-paint', (e) => {
    const el = e.element,
      name = el && `${el.localName}${el.id ? `#${el.id}` : el.classList[0] ? `.${el.classList[0]}` : ''}`;
    seen.lcp = { time: e.startTime, url: e.url, element: name || 'removed element', size: e.size };
  });
  watch('longtask', (e) => seen.tasks.push(e.duration));
  // hadRecentInput is ignored: nothing is clicked here, and Chromium also sets it for 500 ms after the phone screen size is applied.
  watch('layout-shift', (e) => seen.shifts.push([e.startTime, e.value]));
  watch('long-animation-frame', (e) => e.scripts.forEach((s) => seen.frames.push([s.sourceURL || s.invoker, s.duration])));
}

/* Runs in the page at the end. The four LCP parts follow the web-vitals library. */
function readPage() {
  const seen = globalThis.__routeWeight,
    nav = performance.getEntriesByType('navigation')[0],
    lcp = seen.lcp;
  const ttfb = nav.responseStart,
    file = lcp?.url && performance.getEntriesByType('resource').findLast((e) => e.name === lcp.url && e.startTime <= lcp.time);
  const start = Math.min(lcp?.time ?? 0, Math.max(ttfb, file ? file.requestStart || file.startTime : 0));
  const end = Math.min(lcp?.time ?? 0, Math.max(start, file ? file.responseEnd : 0));
  let cls = 0,
    sum = 0,
    first = 0,
    last = -Infinity; // largest group of shifts: gaps under 1 s, at most 5 s long
  for (const [time, value] of seen.shifts) {
    if (time - last > 1000 || time - first > 5000) {
      sum = 0;
      first = time;
    }
    sum += value;
    last = time;
    cls = Math.max(cls, sum);
  }
  return {
    ttfb,
    cls,
    lcp: lcp && {
      ...lcp,
      parts: {
        'first byte': Math.min(ttfb, lcp.time),
        'load delay': start - Math.min(ttfb, lcp.time),
        'load time': end - start,
        'render delay': lcp.time - end,
      },
    },
    tasks: seen.tasks,
    frames: seen.frames,
    finalUrl: location.href,
  };
}

const kindOf = (type, mime = '', url = '') => {
  if (/javascript|ecmascript/.test(mime)) return 'js';
  if (/css/.test(mime)) return 'css';
  if (/font/.test(mime) || /\.(woff2?|ttf|otf)(\?|$)/.test(url)) return 'font';
  if (/^image\//.test(mime)) return 'image';
  return { Document: 'html', Script: 'js', Stylesheet: 'css', Font: 'font', Image: 'image', Media: 'media' }[type] ?? 'other';
};

async function loadOnce(browser, url, { cpu, network, desktop, cookies, userAgent, timeout, inspect }) {
  // A new context is a private window: empty cache, no cookies.
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const requests = new Map(),
    sessions = new Set([sessionId]);
  let lastEvent = Date.now(),
    loaded = false;
  const page = (method, params) => browser.send(method, params, sessionId);

  // Frames from other sites and workers are separate targets. Without this their requests would be missing.
  const prepare = async (session, isPage) => {
    const optional = (method, params) => browser.send(method, params, session).catch(() => {});
    const steps = [optional('Network.enable')];
    if (userAgent) steps.push(optional('Network.setUserAgentOverride', { userAgent }));
    if (network)
      steps.push(
        limitNetwork(browser, session, network).catch((error) => {
          if (isPage) throw error;
        }),
      );
    steps.push(
      optional('Emulation.setCPUThrottlingRate', { rate: cpu }),
      optional('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
    );
    await Promise.all(steps);
    if (!isPage) await optional('Runtime.runIfWaitingForDebugger');
  };
  const stop = browser.on(({ method, params: p, sessionId: from }) => {
    if (!sessions.has(from)) return;
    if (method === 'Target.attachedToTarget') {
      sessions.add(p.sessionId);
      prepare(p.sessionId, false).catch(() => {});
      return;
    }
    if (method === 'Page.loadEventFired') {
      loaded = true;
      lastEvent = Date.now();
      return;
    }
    if (!method.startsWith('Network.') || !p.requestId) return;
    if (method === 'Network.requestWillBeSent') {
      if (!/^https?:/.test(p.request.url)) return;
      const old = requests.get(p.requestId);
      const r = old ?? { bytes: 0, received: 0, hops: 0, start: p.timestamp, initiator: p.initiator, open: true };
      if (p.redirectResponse) {
        r.bytes += p.redirectResponse.encodedDataLength ?? 0;
        r.hops++;
      }
      requests.set(p.requestId, Object.assign(r, { url: p.request.url, type: p.type ?? r.type, open: true }));
    }
    const r = requests.get(p.requestId);
    if (!r) return;
    if (method === 'Network.responseReceived')
      Object.assign(r, {
        status: p.response.status,
        mime: p.response.mimeType,
        type: p.type,
        stream: /event-stream/.test(p.response.mimeType),
      });
    if (method === 'Network.dataReceived') r.received += p.encodedDataLength;
    if (method === 'Network.loadingFinished') Object.assign(r, { open: false, end: p.timestamp, bytes: r.bytes + p.encodedDataLength });
    if (method === 'Network.loadingFailed') Object.assign(r, { open: false, end: p.timestamp, bytes: r.bytes + r.received, failed: true });
    if (!r.stream) lastEvent = Date.now();
  });

  try {
    await Promise.all([page('Page.enable'), page('Runtime.enable'), prepare(sessionId, true)]);
    await page(
      'Emulation.setDeviceMetricsOverride',
      desktop
        ? { width: 1350, height: 940, deviceScaleFactor: 1, mobile: false }
        : { width: 412, height: 823, deviceScaleFactor: 1.75, mobile: true },
    );
    for (const cookie of cookies) await page('Network.setCookie', { ...cookie, url });
    await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${observePage})()` });
    // Coverage and stack traces slow the page, so they get their own load that is not timed.
    if (inspect)
      await Promise.all([
        page('Debugger.enable'),
        page('Profiler.enable'),
        page('Profiler.startPreciseCoverage', { callCount: false, detailed: true }),
      ]);
    const { errorText } = await page('Page.navigate', { url });
    if (errorText) throw new Error(`the page did not load: ${errorText}`);

    const started = Date.now();
    let settled = true;
    while (!loaded || Date.now() - lastEvent < 1500 || [...requests.values()].some((r) => r.open && !r.stream)) {
      if (Date.now() - started > timeout) {
        if (!loaded) throw new Error(`the page did not finish loading in ${timeout} ms`);
        settled = false; // for example a page that polls all the time
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const main = [...requests.values()][0];
    if (main?.status >= 400) throw new Error(`the page answered with status ${main.status}, so there is nothing to measure`);
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression: `(${readPage})()`, returnByValue: true });
    if (exceptionDetails) throw new Error('could not read the timings in the page');
    const coverage = inspect ? (await page('Profiler.takePreciseCoverage')).result : [];
    for (const r of requests.values()) {
      if (r.open) r.bytes += r.received;
      r.kind = kindOf(r.type, r.mime, r.url);
    }
    return { ...result.value, requests: [...requests.values()], coverage, settled };
  } finally {
    stop();
    await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  }
}

async function limitNetwork(browser, session, [latency, down, up]) {
  const conditions = { latency, downloadThroughput: down * 125, uploadThroughput: up * 125 };
  try {
    await browser.send(
      'Network.emulateNetworkConditionsByRule',
      { matchedNetworkConditions: [{ urlPattern: '', ...conditions }] },
      session,
    );
  } catch {
    // browsers before the "ByRule" command
    await browser.send('Network.emulateNetworkConditions', { offline: false, ...conditions }, session);
  }
}

// ---------- numbers ----------

/** Last two labels of a host, or three for names like example.co.uk and shared hosts like name.github.io. */
export function siteOf(host) {
  if (/^[\d.]+$|:|^localhost$/.test(host)) return host;
  const labels = host.split('.');
  const three =
    /(^|\.)((com?|net|org|gov|edu|ac)\.[a-z]{2}|(github|gitlab)\.io|(vercel|netlify|web|fly|onrender)\.app|(pages|workers|deno)\.dev|herokuapp\.com|cloudfront\.net|amazonaws\.com|azurewebsites\.net)$/.test(
      host,
    );
  return labels.slice(three ? -3 : -2).join('.');
}

export function unusedByScript(coverage) {
  const scripts = new Map();
  for (const { url, functions } of coverage) {
    if (!/^https?:/.test(url) || !functions.length) continue;
    const ranges = functions.flatMap((f) => f.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    const size = Math.max(...ranges.map((r) => r.endOffset)),
      used = new Uint8Array(size);
    for (const r of ranges) used.fill(r.count > 0 ? 1 : 0, r.startOffset, r.endOffset); // an inner range comes later and wins
    const old = scripts.get(url) ?? { size: 0, unused: 0 };
    scripts.set(url, { size: old.size + size, unused: old.unused + size - used.reduce((sum, v) => sum + v, 0) });
  }
  return scripts;
}

/** Follows each request back to the file that asked for it and returns the longest line of files. */
export function longestChain(requests) {
  const byUrl = new Map(requests.map((r) => [r.url, r]));
  const askedBy = (r) => {
    const urls = [r.initiator?.url];
    for (let stack = r.initiator?.stack; stack; stack = stack.parent) urls.push(...stack.callFrames.map((f) => f.url));
    return urls.map((url) => byUrl.get(url)).find((p) => p && p !== r && p.start <= r.start) ?? (r === requests[0] ? null : requests[0]);
  };
  let best = [];
  for (const r of requests) {
    const chain = [];
    for (let at = r; at && !chain.includes(at); at = askedBy(at)) chain.unshift(at);
    if (chain.length > best.length || (chain.length === best.length && chain.at(-1).end > best.at(-1)?.end)) best = chain;
  }
  const start = requests[0]?.start ?? 0;
  return best.map((r) => ({ url: safeUrl(r.url), end: ((r.end ?? r.start) - start) * 1000 }));
}

export function summarizeRuns(runs, inspected, url, ownHosts) {
  const page = new URL(runs[0].finalUrl),
    own = new Set([siteOf(page.hostname), siteOf(new URL(url).hostname), ...ownHosts.map(siteOf)]);
  const isOwn = (r) => own.has(siteOf(new URL(r.url).hostname));
  const mid = (pick) => median(runs.map(pick)),
    bytes = (list) => list.reduce((sum, r) => sum + r.bytes, 0);
  const kinds = Object.fromEntries(
    ['html', 'js', 'css', 'font', 'image', 'media', 'other'].map((kind) => [
      kind,
      mid((run) => bytes(run.requests.filter((r) => r.kind === kind))),
    ]),
  );
  // Parts and lists come from one real load, the one in the middle by LCP, so that they fit together.
  const typical = [...runs].sort((a, b) => (a.lcp?.time ?? Infinity) - (b.lcp?.time ?? Infinity))[Math.floor((runs.length - 1) / 2)];
  const scripts = unusedByScript(inspected.coverage),
    unused = [];
  for (const r of inspected.requests) {
    const found = r.kind === 'js' && scripts.get(r.url);
    if (found && r.bytes)
      unused.push({ url: safeUrl(r.url), bytes: r.bytes, share: found.unused / found.size, wasted: (r.bytes * found.unused) / found.size });
  }
  const others = {},
    busy = {};
  for (const r of typical.requests)
    if (!isOwn(r)) {
      const host = new URL(r.url).hostname;
      others[host] = (others[host] ?? 0) + r.bytes;
    }
  for (const [source, time] of typical.frames) {
    const name = /^https?:/.test(source) ? safeUrl(source) : source;
    busy[name] = (busy[name] ?? 0) + time;
  }
  const top = (object, n) =>
    Object.entries(object)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n);
  return {
    finalUrl: safeUrl(page),
    redirected: safeUrl(page) !== safeUrl(url),
    kinds,
    total: mid((run) => bytes(run.requests)),
    thirdParty: mid((run) => bytes(run.requests.filter((r) => !isOwn(r)))),
    thirdPartyHosts: top(others, 5),
    requests: mid((run) => run.requests.reduce((n, r) => n + 1 + r.hops, 0)),
    failed: typical.requests.filter((r) => r.failed || r.status >= 400).map((r) => safeUrl(r.url)),
    failedOwn: typical.requests
      .filter((r) => isOwn(r) && /^(js|css)$/.test(r.kind) && (r.failed || r.status >= 400))
      .map((r) => safeUrl(r.url)),
    largest: [...typical.requests]
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 6)
      .map((r) => ({ url: safeUrl(r.url), kind: r.kind, bytes: r.bytes, own: isOwn(r) })),
    unusedJs: {
      share: unused.reduce((s, u) => s + u.wasted, 0) / (unused.reduce((s, u) => s + u.bytes, 0) || 1),
      files: unused.sort((a, b) => b.wasted - a.wasted).slice(0, 5),
    },
    longTasks: mid((run) => run.tasks.length),
    blocking: mid((run) => run.tasks.reduce((sum, t) => sum + t - 50, 0)),
    longest: mid((run) => Math.max(0, ...run.tasks)),
    busyScripts: top(busy, 3),
    lcp: runs.every((run) => run.lcp) ? mid((run) => run.lcp.time) : null,
    lcpRuns: runs.map((run) => run.lcp?.time ?? null),
    lcpDetail: typical.lcp && { ...typical.lcp, url: /^https?:/.test(typical.lcp.url) ? safeUrl(typical.lcp.url) : '' },
    cls: mid((run) => run.cls),
    chain: longestChain(inspected.requests),
    settled: runs.every((run) => run.settled),
  };
}

export function checkBudget(result, budget) {
  const unknown = Object.keys(budget).filter((name) => !BUDGETS[name] || !(budget[name] >= 0));
  if (unknown.length || !Object.keys(budget).length)
    throw new Error(
      `budget: ${unknown.length ? `cannot use ${unknown.join(', ')}` : 'it is empty'}. Names with a number: ${Object.keys(BUDGETS).join(', ')}`,
    );
  return Object.entries(budget).map(([name, limit]) => {
    const value = BUDGETS[name](result);
    // No value (no LCP was seen) is not a pass.
    return { name, limit, value: value == null ? null : Math.round(value * 1000) / 1000, ok: value != null && value <= limit };
  });
}

function report(r, url, settings) {
  const short = (link) => {
    const u = new URL(link),
      own = u.host === new URL(r.finalUrl).host;
    const name = `${own ? '' : u.host}${u.pathname}${u.search}`;
    return name.length > 80 ? `${name.slice(0, 38)}...${name.slice(-38)}` : name;
  };
  print(`${safeUrl(url)}\n${settings}`);
  if (r.redirected) print(`note: the page measured is ${r.finalUrl} (redirect). Is it the one you want, or a login page?`);
  print(`\nBytes received (compressed): ${kb(r.total)} in ${r.requests} requests`);
  print(
    `  ${Object.entries(r.kinds)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k} ${kb(v)}`)
      .join(', ')}`,
  );
  print(
    `  first party ${kb(r.total - r.thirdParty)}, third party ${kb(r.thirdParty)}${r.thirdPartyHosts.length ? `: ${r.thirdPartyHosts.map(([host, bytes]) => `${host} ${kb(bytes)}`).join(', ')}` : ''}`,
  );
  print('\nLargest files');
  print(table(r.largest.map((f) => ['', kb(f.bytes), f.kind, `${short(f.url)}${f.own ? '' : ' (third party)'}`])));
  print(`\nUnused JS while loading: ${(r.unusedJs.share * 100).toFixed(0)}% (code for later clicks counts as unused)`);
  if (r.unusedJs.files.length)
    print(table(r.unusedJs.files.map((f) => ['', kb(f.wasted), `${(f.share * 100).toFixed(0)}% of`, short(f.url)])));
  print(`\nMain thread: ${r.longTasks} long tasks, ${ms(r.blocking)} over the 50 ms limit, longest ${ms(r.longest)}`);
  r.busyScripts.forEach(([source, time]) => print(`  ${ms(time)}  ${/^https?:/.test(source) ? short(source) : source}`));
  if (r.lcp == null) print('\nLCP: not seen in every load');
  else {
    print(
      `\nLCP ${ms(r.lcp)} (loads: ${r.lcpRuns.map(ms).join(', ')})  ${r.lcpDetail.element}${r.lcpDetail.url ? ` ${short(r.lcpDetail.url)}` : ''}`,
    );
    print(
      `  ${Object.entries(r.lcpDetail.parts)
        .map(([k, v]) => `${k} ${ms(v)} (${((100 * v) / r.lcpDetail.time).toFixed(0)}%)`)
        .join(', ')}`,
    );
  }
  print(`CLS ${r.cls.toFixed(3)} (while loading, without scrolling)`);
  print(`\nLongest request chain: ${r.chain.length} files, one after the other`);
  r.chain.forEach((c) => print(`  ${ms(c.end).padStart(8)}  ${short(c.url)}`));
  if (r.failed.length) print(`\nFailed requests: ${r.failed.slice(0, 5).map(short).join(', ')}`);
  if (!r.settled) print('note: the page never became quiet, so the numbers stop at the time limit.');
}

runMain(
  import.meta.url,
  USAGE,
  {
    budget: { type: 'string' },
    runs: { type: 'string', default: '3' },
    network: { type: 'string', default: 'slow-4g' },
    cpu: { type: 'string', default: '4' },
    desktop: { type: 'boolean' },
    'cookie-env': { type: 'string' },
    'first-party': { type: 'string', multiple: true },
    browser: { type: 'string' },
    'no-sandbox': { type: 'boolean' },
    timeout: { type: 'string', default: '60000' },
    json: { type: 'boolean' },
  },
  async (values, [url, ...extra]) => {
    if (!/^https?:\/\//.test(url ?? '') || extra.length) throw usageError('give one http or https URL');
    if (!(values.network in NETWORKS)) throw usageError(`--network must be one of ${Object.keys(NETWORKS).join(', ')}`);
    const budget = values.budget && JSON.parse(readText(values.budget));
    if (budget) checkBudget({ kinds: {}, unusedJs: {} }, budget); // a wrong name should fail before the slow part
    const file = findBrowser(values.browser);
    if (!file) throw new Error('no Chrome, Edge, Chromium or Brave found. Give one with --browser or CHROME_PATH');
    const network = NETWORKS[values.network],
      count = wholeNumber(values.runs, '--runs', 1);
    const cookies = values['cookie-env']
      ? fromEnv(values['cookie-env'])
          .split(/;\s*/)
          .filter(Boolean)
          .map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1) }))
      : [];
    const options = {
      cpu: wholeNumber(values.cpu, '--cpu', 1),
      network,
      desktop: values.desktop,
      cookies,
      timeout: wholeNumber(values.timeout, '--timeout', 1000),
    };

    const browser = await openBrowser(file, { noSandbox: values['no-sandbox'] });
    let result, version;
    try {
      version = (await browser.send('Browser.getVersion')).product;
      // Many sites choose the phone page by user agent, not by screen size.
      if (!values.desktop)
        options.userAgent = `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${/\d+/.exec(version)[0]}.0.0.0 Mobile Safari/537.36`;
      const runs = [];
      for (let i = 0; i < count; i++) runs.push(await loadOnce(browser, url, options));
      result = summarizeRuns(runs, await loadOnce(browser, url, { ...options, inspect: true }), url, values['first-party'] ?? []);
    } finally {
      await browser.close();
    }
    const settings = `${count} loads with an empty cache, median. CPU ${options.cpu}x slower, network ${values.network}${network ? ` (${network[0]} ms delay, ${network[1] / 1000} Mbit/s)` : ''}, ${options.desktop ? 'desktop 1350x940' : 'phone 412x823'}, ${version}`;
    const limits = budget ? checkBudget(result, budget) : [];
    if (values.json) print(JSON.stringify({ tool: 'route-weight', url: safeUrl(url), settings, ...result, budget: limits }, null, 1));
    else {
      report(result, url, settings);
      if (limits.length)
        print(`\nBudget\n${table(limits.map((l) => ['', l.ok ? 'ok' : 'BROKEN', l.name, `${l.value ?? 'no value'} of ${l.limit}`]))}`);
    }
    if (limits.length && result.redirected) {
      console.error(`error: the budget was measured on ${result.finalUrl}, not on the page you asked for. Give the final address`);
      return 2;
    }
    if (limits.length && result.failedOwn.length) {
      console.error(`error: ${result.failedOwn[0]} did not load, so the budget says nothing. A missing file weighs nothing`);
      return 2;
    }
    return limits.some((l) => !l.ok) ? 1 : 0;
  },
);
