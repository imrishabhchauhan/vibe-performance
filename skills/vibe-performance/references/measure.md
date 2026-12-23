---
name: measure
owns: [splitting the time, sample sizes, before and after method, the four verdicts, field against lab, load tests, proof that the work happened, speed budgets in CI, removed load against added capacity]
open_when: "you need a number, a before and after, a load test or a speed budget, or something is slow and nobody knows where"
not_here: {page load parts: page-load, clicks and frames: runtime, query plans: database, server CPU and memory profiles: cpu-memory}
---
# Measure

## Decide
1. **Split the time before you change anything.** Take one slow action and give each part a number: connection and redirects, waiting in a queue or pool, app code, database, other services, download, browser. Work on the largest part.
   `Server-Timing: db;dur=121.3, render;dur=40` puts the server parts next to the network time in the browser. It is public: send it to staff or in test only, with neutral names.
2. **Name what limits it**: CPU, database, a lock or pool, distance, disk, a rate limit. Slow with an idle CPU means waiting; faster code will not help.
3. **Lab finds the cause, field data says if users have the problem.** If they disagree, trust field data, after you check that it is for this page and not the whole site.
4. **Same method before and after**: same build type (production), data size, cache state, region and network. Mix the runs (A B B A), because a machine drifts. Change one thing at a time, and freeze the test before you change the code.
   `node scripts/compare.mjs <url A> <url B>` or `--command "<A>" "<B>"`; `scripts/time-sample.mjs` times one target.
5. **Give one of four verdicts**, with the median, the range and the number of runs:

| Verdict | When |
|---|---|
| faster, slower | The range of the change excludes zero, and the change is big enough to matter |
| no measurable difference | The whole range is inside plus or minus the smallest change that matters |
| inconclusive | Too few runs, too much noise, errors differ, or nobody can name what limits it |

   Revert a change that is not "faster", unless it also makes the code simpler.
6. **Say if you removed load or added capacity.** Compare work per request at the same request rate: queries, rows read, bytes, CPU time. If it fell, you removed load. If only the time fell, you bought capacity or moved the work to a cache, a queue or the client; count it there too.

## Samples needed

| Claim | Fewest runs* | 95% of estimates fall within** |
|---|---|---|
| median | 5 per side to compare at all | 20 runs: -26% to +28%. 100 runs: 12% |
| p95 | 59 | 59 runs: -20% to +39%. 1,000 runs: 7% |
| p99 | 299 | 1,000 runs: 12%. 5,000 runs: 5% |
| p99.9 | 2,995 | |

\* 95% chance that at least one run is slower than the true percentile, if runs do not influence each other. This is the lowest number that says anything, not a precise one. \*\* Simulated with skewed times; a longer tail needs more.

Under 59 runs, report the median and the range, no p95. Percentiles from several servers or minutes cannot be averaged; merge the raw samples or histograms.

## Traps
- **Fast because nothing happened.** An empty list, a cached error, a swallowed timeout or a lazy part that never ran all look like a win. In a test, an endpoint that returned 200 with no rows had a p95 of 0.7 ms. Check the content, not only the status.
- **Looping users hide overload.** They wait for each answer, so a slow server gets fewer requests. On one server that can do 100 requests a second, 10 looping users saw a p95 of 141 ms; at 150 arrivals a second it was 6.3 s after 15 seconds and still rising. Test by arrival rate.
- **Many calls make the rare case common.** If 1% of calls are slow, each by its own chance, a page with 10 calls meets one 9.6% of the time, with 100 calls 63%.
- A lab page load has no clicks, so it has no INP. Total Blocking Time is only a stand-in. It also misses layout shift after the load.
- Public Chrome field data is a 28-day window: a fix needs four weeks to show in full. Use your own field data for a quick answer.
- No data is not a pass. Safari reports LCP and INP since 26.2; layout shift and long animation frames come from Chromium only.
- After you fix back/forward restores, the load numbers can look worse: the fastest repeat loads leave the data. Split by navigation type.
- In a single-page app, INP and CLS cover the whole visit under the first URL, and later views have no LCP. Chrome 151+ can report them as `soft-navigation` entries.

## Load test
Run it only against a system you may load, with email, payment and other outside calls replaced by fakes. Raise the rate until a limit breaks; the last good rate is the capacity.

```js
import http from 'k6/http';
import { check } from 'k6';

const RATE = Number(__ENV.RATE || 20); // requests per second to prove
export const options = {
  scenarios: {
    steady: {
      executor: 'constant-arrival-rate',
      rate: RATE, timeUnit: '1s', duration: __ENV.DURATION || '2m',
      preAllocatedVUs: RATE * 2, maxVUs: RATE * 10,
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    dropped_iterations: ['count==0'],
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max', 'count'],
};

export default function () {
  const res = http.get(__ENV.URL, { headers: { Authorization: __ENV.AUTH || '' } });
  check(res, { 'has rows': (r) => r.status === 200 && r.json('items.#') > 0 });
}
```
`k6 run -e URL=https://staging.example.com/api/items -e RATE=50 load.js`. Exit code 99 means a limit broke. `dropped_iterations` above 0 means the planned rate was not reached: the server fell behind, or the test machine is too small. Vary the ids if the cache would answer a repeated URL.

## Defaults
- Field limits at the 75th percentile, phone and desktop apart: LCP 2.5 s, INP 200 ms, CLS 0.1.
- Smallest change that matters: 5%. Runs per side: 30.
- Lab page audits: median of 5 runs, one at a time. That is about twice as stable as one run.
- **CI budgets**: fail on counts that do not vary (compressed script bytes per route, requests per page, queries per request). `scripts/route-weight.mjs <url> --budget limits.json` checks a page. Use time only as a median with a wide margin; shared runners are noisy.

## Prove
- Compare A with A: it must not say faster or slower. Add a 50 ms wait to B: it must say slower.
- Point the load test at an empty result: it must fail.
- Plant a large import or an extra query in a branch: the CI budget must fail.
