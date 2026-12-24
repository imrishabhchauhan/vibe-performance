---
name: stack-nextjs
owns: [Next.js caching and invalidation, Cache Components, Suspense and loading files, image component settings, link prefetch, bundle analysis, self-hosting, React Compiler]
open_when: "the project uses Next.js or React and a page, navigation, cache or build is slow, stale or larger than expected"
not_here: {load parts that apply to any framework: page-load, clicks and frames: runtime, cache rules for any stack: caching, row rules and database clients: stack-supabase}
---
# Next.js and React
Checked 2026-12-23 against Next.js 16.5 (App Router). **First read the installed version in the lockfile and `cacheComponents` in `next.config`**: they decide which half of this file is true. If the project is newer, read the official upgrade guide before you rely on a name or default here.

## Decide
1. **Measure a production build** (`next build`, then `next start`). The dev server does not prefetch and does not show real cache behavior.
2. **Which cache model?**

| | `cacheComponents: true` | Off or older |
|---|---|---|
| Default | Everything runs per request unless marked `'use cache'` | `fetch` is not cached, but see the first trap |
| Cache one function | `'use cache'` + `cacheLife` + `cacheTag` | `unstable_cache(fn, keyParts, { tags, revalidate })` |
| Page shell | Static part at once, the rest streams in through `<Suspense>` | Whole route static or dynamic; `loading.js` streams |

3. **Who must see the change?**

| Case | Call |
|---|---|
| The user who just saved (Server Action) | `updateTag(tag)`: the next read waits for new data |
| Everyone else, a short delay is fine | `revalidateTag(tag, 'max')`: serves the old copy once more, refreshes behind it |
| Webhook or Route Handler, old data not allowed | `revalidateTag(tag, { expire: 0 })` |

   `updateTag` works only in Server Actions. `revalidateTag(tag)` with one argument is deprecated. The refresh runs on the next visit, not at the call, and open pages do not change after a Route Handler call.

## Traps
**Caching**
- Without Cache Components, a plain `fetch` in a page that uses no request data runs once during `next build` and stays frozen until the next deploy.
- `'use cache'` keeps entries in the memory of one server process. On serverless they mostly do not survive between requests, and a deploy empties them. `'use cache: remote'` is shared but costs a network trip, so use it only where hits are frequent. Its entries can outlive a deploy as long as the function's code and settings are the same: after a migration or a change in the CMS, purge the tag.
- Set `cacheLife` every time. The default is 5 minutes in the browser, 15 minutes on the server, and no end date.
- A lifetime with `revalidate: 0` or `expire` under 5 minutes takes that part out of the static page.
- `cookies()`, `headers()` and `searchParams` inside `'use cache'` throw, sometimes only at run time. Read them outside and pass the value; it becomes part of the key.
- `unstable_cache` builds its key from the arguments and the function text. A variable from outside the function (tenant id) is not in the key: pass it, or add it to `keyParts`. Otherwise tenants share an entry.
- Tags are case-sensitive and at most 256 characters; a longer one does nothing, without an error.
- A CDN in front keeps its own copy until `s-maxage` ends. Purge it as well. Its key must include the `_rsc` parameter, or users get data instead of a page.
- Login checks in `proxy` (called `middleware` before 16) must run before the CDN cache, not behind it.

**Navigation and streaming**
- `loading.js` does not cover the layout in its own folder. A layout that reads cookies or uncached data holds every navigation, with no loading state. Move that read into the page or its own `<Suspense>`.
- A `<Suspense>` above a layout that both pages share does not show its fallback on a client navigation. Put it below.
- Keep the LCP element outside `<Suspense>`. Give each fallback the size of the real content.
- A streamed page has already sent status 200, so a late `notFound()` stays 200. Check that the item exists before the boundary.
- `<Link>` to a Route Handler can run it by prefetch: sign out, downloads. Use `<a>` or `prefetch={false}`.
- Server Actions run one after another per client. Do not use them for parallel reads.

**Images**
- LCP image in 16: `loading="eager"` and `fetchPriority="high"`. `priority` is deprecated. `preload` does not raise priority, and `fetchPriority` alone does not turn lazy loading off.
- `fill` without `sizes` loads files for the full screen width. `width` without `sizes` gives only a 1x and 2x file, too large when CSS shrinks the image on phones.
- `quality` accepts only values listed in `images.qualities` (default 75); others are changed to the nearest one.
- Optimized images stay for at least 4 hours and cannot be purged: change the URL. The optimizer does not forward cookies and stores what it gets, so private images need `unoptimized` and a route that checks access on each read. A signed URL works for anyone who has it, and a cache can serve its answer after it ended.

**React**
- The React Compiler is off by default (`reactCompiler: true` plus its Babel plugin). It memoizes components and hooks, not plain functions, and does not share results between components. Leave existing `useMemo` in place when you turn it on.
- TanStack Query: `initialData` counts for every key of the hook, so a new filter shows the first list as fresh. Give it only to the first key, or hydrate the query from the server.

**Build and hosting**
- 16 builds with Turbopack and stops if it finds a custom webpack config; `--webpack` keeps the old way. Next.js 17 (early 2027) has no webpack at all, and 16 gets fixes until late 2028: plan the move of custom loaders.
- A file path built from variables (`path.join(process.cwd(), folder, name)`) makes file tracing pack whole folders into the function. Use a fixed path, or `outputFileTracingIncludes` and `outputFileTracingExcludes`.
- 16 no longer prints route sizes. Use `npx next analyze` (16.1+; `--output` writes files).
- nginx holds streamed pages: send `X-Accel-Buffering: no`.
- Several servers: tags are tracked per process. Set a shared cache handler, the same `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` and a `deploymentId`, or a purge reaches one server only.

## Defaults
- Personal pages: no shared cache; static shell plus `<Suspense>` around the personal part.
- Shared lists: `'use cache'`, `cacheLife('minutes')`, one tag per list and one per item.
- New projects have Cache Components on. In an older one, turn it on in its own change, not together with another fix.

## Prove
- Save as a user, reload as the same user and as a second user, with `next start` and two server processes. An old value for the first user is a failure.
- Click a link on a slow connection in the production build. If the old page stays until the data arrives, a layout or a missing boundary holds the navigation.
- Request a cached route as two tenants. Any shared personal data is a failure; look at `unstable_cache` keys first.
- Compare script bytes per route before and after with the analyzer, compressed.
