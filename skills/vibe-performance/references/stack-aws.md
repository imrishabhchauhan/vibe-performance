---
name: stack-aws
owns: [Lambda limits and scaling, SQS with Lambda, RDS Proxy pinning, RDS and Aurora storage and scaling limits, load balancer and API Gateway timeouts, ECS scaling speed, S3 upload rules, AWS cost traps]
open_when: "the project runs on AWS: Lambda, ECS, RDS, Aurora, SQS, S3, an Application Load Balancer or API Gateway"
not_here: {general pool and retry and queue rules: resilience, regions and scaling decisions: infrastructure, PostgreSQL queries: database}
---
# AWS
Limits and prices checked 2026-12. Read the current page before a purchase.

## Decide
1. **Slow only at some hours?** Look at budgets that run out before you touch SQL: `EBSIOBalance%`, `EBSByteBalance%`, CPU credits on `t` classes, `BurstBalance` on gp2.
2. **Does the pool really share connections?** With RDS Proxy compare `DatabaseConnectionsCurrentlySessionPinned` with `DatabaseConnections`. Mostly pinned means that you pay for a proxy that does not pool.
3. **Where does the request end?** The shortest limit wins: API Gateway 29 s (REST) or 30 s (HTTP), load balancer idle 60 s, Lambda's own timeout. Set the inner ones shorter.

| Symptom | Look at |
|---|---|
| Random 502, no app log line | Keep-alive shorter than the load balancer's idle timeout |
| Same message processed twice | Visibility timeout against function timeout |
| Database slow for minutes after a quiet time | Aurora minimum capacity |
| New containers come after the spike | Metric period of the scaling rule |
| NAT gateway or data transfer is a top cost line | Gateway endpoints, zones of app and database |

## Traps
**RDS Proxy pinning, PostgreSQL**
- Pinned until the session ends by: `SET`, SQL `PREPARE`, `DISCARD ALL` (some pools send it on every return), temporary tables, `LISTEN`, cursors, `nextval`, session advisory locks, any statement above 16 KB.
- `SET LOCAL` inside `BEGIN ... COMMIT` does not pin. `set_config(name, value, true)` does, although PostgreSQL treats both the same. For tenant settings under row security, send `SET LOCAL` and quote the value safely, since it takes no parameters.
- Large `IN` lists and bulk inserts pass 16 KB easily. Send arrays as parameters.
- It does not see what a stored function does. A function that sets a session value causes no pin, and the value can reach the next client. Set tenant values only with `SET LOCAL` in the transaction itself.
- A pinned connection that sits idle in the app's own pool still holds its database connection. Keep that pool small.
- MySQL: prepared statements pin, in both protocols.

**Lambda**
- One full CPU starts at 1,769 MB. Below that, more memory is also more CPU, so a CPU-bound function can cost the same and finish sooner. Test three sizes.
- Start code is limited to 10 s and is billed. Move large imports behind the path that needs them.
- The environment freezes after the response. Work left in the background pauses and continues inside a later request, maybe another user's. Await it or queue it.
- Connections go stale while frozen. Reconnect on the first error, and keep one connection per environment.
- Total database connections = environments x pool size. Pool size 1, reserved concurrency as the upper limit.
- SnapStart does not work for Node.js or together with provisioned concurrency. Values that must be unique (random seeds, ids, tokens) and connections must be made after the restore, or copies share them.
- One function gains at most 1,000 environments every 10 s. Above that, calls are throttled.

**SQS to Lambda**
- Visibility timeout at least 6 times the function timeout, plus the batch window. AWS only checks that it is not shorter than the function timeout.
- One bad message returns the whole batch. Turn on `ReportBatchItemFailures` and return only the failed ids. On a FIFO queue, stop at the first failure and return it with all later ones, or the order breaks.
- `maxReceiveCount` 5 or more, so that a few throttled tries do not use up all chances.
- Protect the database with "maximum concurrency" on the event source, below the function's reserved concurrency. Reserved concurrency alone sent good messages to the dead-letter queue in AWS's own test.

**RDS and Aurora**
- gp3 below 400 GiB is fixed at 3,000 IOPS and 125 MiB/s (PostgreSQL, MySQL, MariaDB). From 400 GiB it starts at 12,000 and 500 MiB/s and can be raised. Going from 360 to 400 GiB can beat a larger instance. A step is at least 10%, and storage can never be made smaller again.
- gp2 gives 3 IOPS per GiB. A 100 GiB volume has 300 and bursts to 3,000 until its credits end.
- Aurora serverless: scaling speed depends on current capacity, so a low minimum is slow to grow. Scaling down also drops cached pages. Set the minimum to hold the working set in memory.
- Auto-pause: about 15 s to wake, 30 s or more after a day of pause. `pg_cron` jobs do not run while paused. A connected RDS Proxy keeps the cluster awake, so it never pauses.

**Load balancer and API Gateway**
- Load balancer idle timeout: 60 s. Set the app server's keep-alive above it, for example 65 s.
- Regional and private REST APIs can ask for more than 29 s. Edge-optimized REST APIs and HTTP APIs cannot. For longer work return a job id.
- A Lambda behind the load balancer can return at most 1 MB.

**ECS**
- Since June 2026, scaling can use 20-second CPU and memory metrics. AWS's own test: 386 s down to 109 s from spike to scaled. You must turn it on, and the metrics cost extra.

**S3 uploads**
- A signed URL ends when the credentials that signed it end, even if you asked for 7 days. With a role that is hours at most.
- For a size limit use a signed `POST`: its policy can set `content-length-range`.
- Multipart from about 100 MB. Unfinished parts are billed and do not show in a normal listing: add an `AbortIncompleteMultipartUpload` rule to every upload bucket.

**Cost**
- NAT gateway: $0.045 per GB on top of the hourly price (US East). Gateway endpoints for S3 and DynamoDB are free and take that traffic off it.
- Traffic between zones is charged. An app in zone A that reads all day from a replica in zone B pays for it.
- The AWS SDKs already retry. Count that before you add your own loop.

## Prove
- Pinning: run normal traffic for 10 minutes and read the pinned metric. Near 0 is good. To find the statement, turn on enhanced logging for a short time in a test environment only, because it can log SQL with data.
- Queue: make one message of ten fail. Only that one may come back; on a FIFO queue, that one and all later ones.
- Double run: let a handler run close to its timeout. The message must not appear in a second environment meanwhile.
- Spike: note the time of the first alarm, the first new instance and its first request served. The largest of the three gaps is the one to fix.
- Cost: compare usage quantity (GB, GB-seconds, IOPS), not only money, for one week before and after.
