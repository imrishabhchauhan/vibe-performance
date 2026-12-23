---
name: caching
owns: [whether to cache, cache keys, Cache-Control and Vary, personal responses in shared caches, invalidation, many misses at once, cache outage, leak test between two users]
open_when: "you want to add, fix or remove a cache or a precomputed copy, users see old data, or a response may be stored by a CDN"
not_here: {slow query that should be fixed first: database, retries and timeouts in general: resilience, prompt caches: ai-calls, framework cache functions: stack-nextjs, restoring pages on Back: page-load}
---
# Caching

## Decide
1. **Is the original as cheap as it can be?** Fix the query, the loop of calls or the payload first. A cache on a slow query still leaves the first user, and every miss, with the slow query.
2. **Should this be cached at all?** Only if it is read far more often than it changes, and someone can say how old it may be. Do not cache money, stock, permissions or quota where a decision depends on them.
3. **Who may see this answer?** This decides the place:

| Answer depends on | Place | Header |
|---|---|---|
| Nothing about the user | Shared cache or CDN | `public, max-age=0, s-maxage=300`, or a CDN-only header |
| The language only | Shared cache with the language in the URL or the key | The same |
| Tenant or role | Server cache with both in the key. Check access before each lookup | `private, no-cache` |
| The user | Server cache with the user in the key | `private, no-store`. `private, max-age=N` only for data that the next person on that computer may see |

4. **Who must see a change, and how soon?**
   - The person who saved: the next read must be new. Delete or replace the entry in the same request, before you answer.
   - Everyone else: a tag purge or a short lifetime.
   - Permission removed: at once. Check permission outside the cache.
5. **An old cache is in the way?** Before you remove it, ask what slow thing it hides, what its hit rate is, and what load comes back.

## Traps
**Shared caches and personal data**
- HTTP blocks shared storage by default only for requests with an `Authorization` header. A session **cookie gives no such protection**: `max-age=60` on a cookie-based response lets a shared cache give it to the next user. `Set-Cookie` does not stop storage by the standard either. Send `private` or `no-store`.
- `public`, `s-maxage` and `must-revalidate` each remove the `Authorization` protection.
- No `Cache-Control` does not mean "not cached". A cache may guess a lifetime (often 10% of the time since `Last-Modified`), and some CDNs store by file extension. A personal export at `/report.csv` is at risk.
- `no-cache` means "store, but check first". Only `no-store` forbids storage, and CloudFront stores even that when the minimum TTL of its cache policy is above 0.
- Some CDNs ignore `Vary` until you configure it. Put the language or tenant in the URL or in the cache key setting. `Vary: Cookie` removes almost all hits.

- `private` keeps other caches out, not other people: the browser keeps the answer after sign-out and can give it to the next account at the same URL. `private, no-cache` works if the server checks access before it answers 304.

**Lifetimes**
- `s-maxage` turns off `stale-while-revalidate` in caches that follow the standard, because it includes `proxy-revalidate`. `must-revalidate` does the same. To serve old while refreshing, use `max-age`, or put both values in `CDN-Cache-Control`.
- A CDN rule can override your header. Read the response at the edge (`Age` and the cache status header), not at the origin.
- A CDN purge does not reach copies in browsers. Use a long `max-age` only for file names with a content hash.

**Keys**
- The key needs every input that changes the answer: tenant, user or role, language, currency, filters, page, sort, feature flag, and a version of the data shape. A missing one gives a wrong or leaked answer; an extra one (request id, tracking parameter, raw time) gives no hits.
- Sort and clean parameters before you build the key. Bound the number of keys, or a crawler fills the cache.

**Writes and misses**
- **Deleting after a write is not enough.** A reader misses and reads the old row, the writer saves and deletes, then the reader stores the old row. It stays until it expires. Put a data version in the key, or let the cache refuse a store that began before the delete. A short lifetime is the safety net.
- Delete after the commit, not inside the transaction.
- **One expiry can hit the database with every reader**: 500 readers at once made 500 queries, with a shared load only 1. Let one caller refresh while others wait or get the old value. In-process sharing covers one server only; use a short lock in the shared cache for many.
- If you store the running promise, remove it when it fails. Otherwise one short error is served until the process restarts.
- Entries written together expire together. Add 10% to 20% random time.
- Cache "not found" briefly, and delete it when the item is created. Do not cache errors as empty results.

**When the cache is down**
- A cache that hangs is worse than one that refuses. With a 5 s timeout the page took 5 s; with 50 ms it took 90 ms.
- Then ask if the database can carry the full load. If not, limit the calls that go through and serve old data; do not send everything on.

## Defaults
- Cache read timeout: 50 to 100 ms in the same region, then go to the source.
- Lists and dashboards: 30 to 300 s, stated on the screen when it matters ("as of 10:42").
- Files with a hash in the name: `public, max-age=31536000, immutable`. HTML: `no-cache`.
- Permission data, if it must be cached: at most 60 s, and only if the owner accepts that a removed user keeps access that long.
- Log hits, misses, refresh time and age. Remove a cache with a hit rate that does not pay for its risk.

## Prove
- **Leak test**, through the real CDN, with users of two tenants:
  `node scripts/cache-leak.mjs <url> --user-a Cookie=COOKIE_A --user-b Cookie=COOKIE_B --only-a TEXT_A --only-b TEXT_B` (names of environment variables; each text is one that only that user may see, such as the email address).
  It asks as A, B, A and signed out. Without both texts it cannot see that a login has ended, and one body shared by everyone gives only CHECK (exit code 2, not a pass). B and the signed-out request must not get A's data. A header that lets a shared cache store a personal response is a failure even if the bodies differ. First plant a leak (`public, max-age=60` on a test route) and see the test fail.
- **Fresh after a save.** Save, then read at once as the same user, and as a second user after the promised time.
- **Expiry under load.** Clear one busy key during a load test and count the queries for it: about 1 per server or 1 in total, not one per request.
- **Cache off.** Block the cache in staging. Pages must work within their time limit.
