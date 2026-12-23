---
name: stack-supabase
owns: [Supabase Auth checks on the server, Supabase policy helpers and advisors, Data API limits and timeouts, Supabase connection modes, Realtime scaling, Edge Function region, Supabase compute limits]
open_when: "the project uses Supabase: supabase-js, @supabase/ssr, auth.uid(), a pooler.supabase.com address, Realtime or Edge Functions"
not_here: {general order for slow row security and paging: database, schema changes: migrations, general pool rules: resilience, when a local token check is enough: infrastructure}
---
# Supabase

## Decide
1. **Which auth call runs per request?** Count them in one page load.

| Server call | What it does | Use it for |
|---|---|---|
| `getUser()` | Always one request to the Auth server | Payments, admin work, role changes, deletes |
| `getClaims()` | Checks the signature locally, but only with asymmetric signing keys. With an older shared secret it calls the Auth server each time | Normal reads |
| `getSession()` | Reads the cookie, no check. A forged cookie passes | Never to decide access on the server |

2. **Which path does the query take?** supabase-js goes through the Data API: grants apply, and row security only on tables where it is switched on. A direct connection as `postgres` or a request with the secret key skips it, so each such query needs the access rule in its own filter.
3. **Which address?** The host decides as much as the port:

| Address | Mode | For |
|---|---|---|
| `[POOLER-HOST]:6543` | Shared pooler, transaction | Serverless functions |
| `[POOLER-HOST]:5432` | Shared pooler, session | Long-running servers on IPv4 |
| `db.[REF].supabase.co:5432` | Direct, IPv6 unless you buy the IPv4 add-on | Migrations, dumps, long-running servers |
| `db.[REF].supabase.co:6543` | Dedicated pooler (paid plans), transaction | High load |

4. **Run the database advisors** (dashboard or CLI) before you search by hand: missing foreign key index (0001), unwrapped auth calls (0003), unused index (0005), several permissive policies (0006), duplicate index (0009).

## Traps
**Auth**
- A move from `getUser()` to `getClaims()` saves a round trip and changes the security: tokens from a signed-out session still pass until `exp`, 1 hour by default. Shorten the token life (5 minutes is the advised minimum) and keep `getUser()` for the actions in the table.
- To see a sign-out without the Auth server, check that the token's `session_id` still has a row in `auth.sessions`. A missing row means signed out. A present row does not prove the session is still valid, because time limits do not delete it.
- Custom claims change only when a new token is issued. A removed admin keeps the claim until then, so sensitive policies read the role from a table.
- The key list for `getClaims()` is cached in memory. A function that starts fresh on each call fetches it each time, and you gain nothing.
- With `@supabase/ssr`, `setAll` also passes cache headers. Put them on the response, also on redirects. Without them a CDN can store a refreshed session cookie and give it to other people.

**Policies** (the safe order is in database)
- Write `(select auth.uid()) = user_id`, name the role with `TO authenticated`, index `user_id`, and repeat `.eq('user_id', id)` in the query.
- Several permissive policies for one role and action are joined with OR and all of them run. Merge them only with a before and after comparison of visible rows.
- Put `SECURITY DEFINER` helpers in a schema that the Data API does not expose. In an exposed schema everyone with execute rights can call them, and by default that is everyone. Set `search_path = ''`; many copied samples leave it out.
- Views skip row security unless they have `security_invoker = true` (see database), and the Data API exposes them like tables.

**Data API**
- It returns at most 1,000 rows by default and gives no error. A total or export computed in the client is then wrong. Count and sum in SQL; page with a stable order.
- Time limits come from the role: `anon` 3 s, `authenticated` 8 s, and the secret key also ends at 8 s. For one slow report, set `statement_timeout` on a database function and call that. Do not raise it for the whole role.
- To see a plan, prefer SQL with `SET LOCAL ROLE authenticated` and `request.jwt.claims`. If you turn on `pgrst.db_plan_enabled`, turn it off again or limit it, because it shows your schema to API callers.

**Connections**
- The shared pooler in transaction mode has no prepared statements. postgres.js and Drizzle: `prepare: false`. Prisma: `pgbouncer=true`. asyncpg: `statement_cache_size=0`. JDBC: `prepareThreshold=0`. The dedicated pooler does support them.
- postgres.js also sends queries in a pipeline, which this mode does not support: requests can hang or return another query's rows. `max_pipeline: 0` stops it but breaks `sql.begin()`. For transactions use session mode, the dedicated pooler or another driver.

**Realtime**
- Postgres Changes checks access once per change **per subscriber**, on one thread. 100 viewers and 10 writes per second are 1,000 checks per second. A larger compute size barely helps.
- Above about 3,000 subscribers on the same changes, use Broadcast from a database trigger on a private channel. Broadcast sends what the trigger puts in, so select the columns there.
- Channel permission is worked out when the client joins or sends a new token. A removed member keeps receiving messages until the token ends.
- Row security is not applied to `DELETE` events. Subscribers can get the primary key of a deleted row, so do not put meaning in it.

**Edge Functions, storage, compute**
- An Edge Function runs near the user. With several queries, run it in the database's region: `x-region` header or the client's `region` option.
- Over 6 MB use resumable uploads. After an overwrite the CDN can serve the old file for up to 60 s; write to a new path. A signed URL that was opened once can be served from the CDN after its token ended, until `cacheControl` ends: keep that time short for private files.
- Small compute sizes have a low base disk speed (Nano 250, Micro 500, Small 1,000 operations per second) and a burst budget. "Fast in the morning, slow after the import" is this budget, not your query. Check the disk budget chart before you change SQL.
- Read replicas lag, and the Data API sends only `GET` requests there. A function call needs `get: true`.

## Prove
- Count auth requests for one page load in the Auth log, before and after. Expect 0 with `getClaims()`, asymmetric keys and a warm server.
- Sign out in one browser, then repeat a request with the old access token. A sensitive action must fail. Note how long a normal read still works.
- Read each table and view with only the publishable key. Any private row is a leak. List the functions that this key may run, and call them only in a test copy: some write.
- Two users from two tenants subscribe to the same table. Change and delete a row of tenant A. User B must see no private value.
- Insert 1,001 rows, read them through the client and count. 1,000 means the limit cut the result.
