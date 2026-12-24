---
name: infrastructure
owns: [regions and round trips, per-request identity checks, cold starts, scaling reaction, health checks and deploys, replicas, cost per request, tracing and server metrics]
open_when: "every request is slow by about the same amount, the first request is slow, scaling comes too late, the cloud bill grows, or nobody can see where server time goes"
not_here: {pools and retries and queues: resilience, sample sizes and load tests: measure, CDN and shared caches: caching, AWS settings: stack-aws}
---
# Infrastructure

## Decide
1. **Distance first.** From the running app, time `SELECT 1` on an open connection 50 times. Median x queries in a row = time lost to distance. Ten queries at 80 ms are 0.8 s, and no index helps.
2. **Place compute beside the database** when a request makes more than one query. Place it near the user only for work that needs no database, or one call. Then cut the steps: one query, one batch, or parallel reads after the access check.
3. **Name the full resource before you buy more:** CPU, memory, disk operations, connections, or a provider limit. Fix the query with the highest total time first. More app servers send more load to a full database.
4. **Can the app survive the scaling gap?** Time from spike to a ready new instance = metric period + alarm periods + start + warm-up. If that is longer than the spare capacity lasts, keep more headroom, scale on a schedule, or refuse extra work early.
5. **State the cost with each fix,** in money per month and per 1,000 requests, before and after.

## Traps
**Regions**
- Serverless platforms choose a default region for new projects. Compare the deployed region with the database region in the running system, not in the config file.
- "Edge" functions run near the user, so often far from the database.
- Also check the regions of the cache, storage, auth provider and model provider.

**Identity checks on every request**
- An auth check over the network adds its full round trip to every request. Do it once per request and pass the result on. A layout, a page and three helpers often each repeat it.
- Verifying a signed token locally removes that trip, but it does not see a sign-out, a ban or a role change until the token expires. Decision:
  - Reads of normal data: local check, short token life (5 to 60 minutes).
  - Payments, admin work, role changes, exports, deletes: ask the auth server or the database each time.
  - "Must stop at once": keep a list of revoked sessions in a fast store and check it with the local token.
- Verify the signature, issuer, audience and expiry. Decoding a token is not verifying it.
- A role or tenant cached in a cookie must be signed or encrypted by the server, bound to the user id, and short-lived. The browser can edit a plain cookie and become admin. `HttpOnly` does not prevent that.
- Do not trade the check for speed in one place only, such as a proxy or middleware. The data layer still checks access.

**Cold starts**
- Compare first and later requests before you blame them. In steady production traffic they are often under 1% of calls; on a quiet site they can be most of them.
- A ping keeps one instance warm. On a platform that runs one request per instance, ten requests at once still start nine.
- Usual causes: large imports, reading secrets, opening connections, too little CPU (on some platforms CPU grows with memory).

**Scaling**
- CPU stays low while requests wait for a database or an API. Scale such services on requests in progress or requests per instance.
- In Kubernetes, CPU targets are a percentage of the **request**, not of the limit. The autoscaler checks every 15 s and waits 5 minutes before it scales down.
- A container CPU limit works by pausing the process. Sign: high p99 with low average CPU. Check `nr_throttled` in the cgroup's `cpu.stat`.
- Each new instance opens a pool. Check the total connections at maximum scale, not at normal scale.

**Health checks and deploys**
- The check that replaces a server asks only if this process answers. With a database query in it, one slow database makes every healthy server look broken, and all of them are replaced at once. Dependencies go into a separate readiness check or an alarm.
- 502 errors during a deploy: the process ends before the load balancer stops sending. On `SIGTERM` keep answering until the balancer has noticed, finish open requests, then exit, all within the platform's stop time. `npm start` as the first process may not pass the signal on: start `node` itself.

**Replicas**
- A replica is behind the primary. After a write, read from the primary for that user, or wait for the position (PostgreSQL 19: `WAIT FOR LSN`).
- Read permissions, bans and balances from the primary.
- A replica does not reduce write load.

**Cost**
- Cost per request = monthly cost of a part / requests per month. Do it per part, because one part usually leads.
- Lines that people miss: data through NAT gateways, traffic between zones, log volume, always-on minimum capacity, old snapshots, preview environments, and serverless functions that are billed while they wait for a slow query.
- A slow query fixed can lower the size of the database. Ask for that second step, or the bill stays the same.

**Metrics and traces**
- Do not use user ids, emails or full URLs as metric labels. Each value makes a new series. Use the route pattern.
- Sampling at the start of a request drops the rare slow ones. Keep all errors and all slow traces, sample the rest.
- `Server-Timing` is visible to anyone who loads the page. Send it to staff or in test only, with short names and no query text.
- Slow-query logs hold bind values in full by default in PostgreSQL. Set `log_parameter_max_length = 0` when queries carry personal data.
- `auto_explain` with `log_analyze` times every statement, also those it does not log. Set `log_timing = off` and a sample rate.

## Defaults
Smallest useful set, in this order:
1. One request id through logs, traces and jobs.
2. Per route pattern: count, error rate, p50, p95.
3. Per request: number of queries, total query time, pool wait, outside call time.
4. Database: `pg_stat_statements`, lock waits, connections in use, replica lag.
5. Queues: age of the oldest job.
6. An alarm on what users feel (errors, p95), not on CPU.

## Prove
- Same request timed from the old and new region, cold and warm apart.
- Spike test: jump from normal to 3x load in seconds. Record errors and p95 until new instances are ready.
- Access test after an auth speed fix: sign out, or remove the role, then repeat the request with the old token. Note how long it still works and tell the owner of the product that number. Then edit the role in the cookie by hand: the request must fail.
- Cost: compare the bill or usage report for the same number of requests, a week after the change.
