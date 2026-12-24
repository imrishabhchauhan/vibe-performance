# Sources: front end, caching, AI calls, Next.js

Own tests ran on 2026-12-23 on Windows 11 with Node.js, k6 2.3.0 and Chromium 160 against local servers. "MDN data" is the npm package `@mdn/browser-compat-data` 8.1.14.

| File | Claim | Source URL or test | Checked |
|---|---|---|---|
| measure | Server-Timing shows backend parts in the browser; supported by all main browsers | https://web.dev/articles/optimize-ttfb , MDN data | 2026-12-23 |
| measure | Field limits LCP 2.5 s, INP 200 ms, CLS 0.1 at the 75th percentile, phone and desktop apart | https://web.dev/articles/vitals | 2026-12-23 |
| measure | Field and lab differ; 28-day window; page or origin data | https://web.dev/articles/lab-and-field-data-differences , https://web.dev/articles/optimize-lcp | 2026-12-23 |
| measure | A lab load has no INP; Total Blocking Time is a stand-in | https://web.dev/articles/inp , https://web.dev/articles/tbt | 2026-12-23 |
| measure | Safari 26.2 has LCP and INP data; layout shift and long animation frames are Chromium only | MDN data | 2026-12-23 |
| measure | bfcache restores leave the load data, so results can look slower | https://web.dev/articles/bfcache | 2026-12-23 |
| measure | Single-page apps: one visit under the first URL; `soft-navigation` entries from Chrome 151 | https://developer.chrome.com/docs/web-platform/soft-navigations , https://web.dev/blog/crux-experimental-soft-navs , MDN data | 2026-12-23 |
| measure | Samples for one value beyond the percentile with 95% chance: 59, 299, 2,995 | Own calculation: ln(0.05) / ln(p) | 2026-12-23 |
| measure | Spread of estimates by number of runs | Own simulation, log-normal times with sigma 0.5 | 2026-12-23 |
| measure | 10 calls at 1% slow give 9.6% slow pages, 100 calls 63% | Own calculation: 1 - 0.99^n | 2026-12-23 |
| measure | Median of 5 audit runs is about twice as stable as 1; do not run several at once | https://github.com/GoogleChrome/lighthouse/blob/main/docs/variability.md | 2026-12-23 |
| measure | Closed and open load models; dropped iterations; exit code on a broken limit | https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/ , https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/dropped-iterations/ , https://grafana.com/docs/k6/latest/using-k6/thresholds/ | 2026-12-23 |
| measure | Load template works; looping users hide overload; an empty answer fails | Own test: server limited to 100 requests/s. Template copied out of the file: 50/s exit 0; 150/s exit 99 (p95 3.7 s after 8 s, 6.3 s after 15 s); empty list exit 99. 10 looping users: p95 141 ms, exit 0 | 2026-12-23 |
| measure | A against A gives no measurable difference; 50 ms added gives slower | Own test with `scripts/compare.mjs`, 30 runs per side | 2026-12-23 |
| page-load | LCP parts and their shares; download is usually not the largest part; one or two high-priority images; low priority for hidden slides | https://web.dev/articles/optimize-lcp , https://web.dev/articles/fetch-priority | 2026-12-23 |
| page-load | What LCP leaves out; it stops at the first input | https://web.dev/articles/lcp | 2026-12-23 |
| page-load | `loading="lazy"` with high priority still waits; images without dimensions are 0 by 0 | https://web.dev/articles/browser-level-image-lazy-loading | 2026-12-23 |
| page-load | Preload for CSS backgrounds, `imagesrcset` and `imagesizes` | https://web.dev/articles/preload-scanner , https://web.dev/articles/preload-responsive-images | 2026-12-23 |
| page-load | No `sizes` means full width; `sizes="auto"` needs lazy loading | https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img , MDN data | 2026-12-23 |
| page-load | Fading in the LCP element hides or delays it | Own test in Chromium, 5 runs each: keyframe fade never counted; transition and script fade counted at 636 to 644 ms for a 600 ms fade; transform only counted at first paint | 2026-12-23 |
| page-load | 500 ms rule for shifts after input; space for late content; fallback font metrics | https://web.dev/articles/optimize-cls , https://web.dev/articles/css-size-adjust | 2026-12-23 |
| page-load | bfcache rules, share of back and forward navigations, `pagehide`, `pageshow` | https://web.dev/articles/bfcache | 2026-12-23 |
| page-load | `unload` no longer fires in Chrome 155+ | https://developer.chrome.com/blog/unload-deprecated-in-chrome , MDN data | 2026-12-23 |
| page-load | Chrome restores `no-store` pages, 3 minutes, dropped on cookie change | https://developer.chrome.com/docs/web-platform/bfcache-ccns | 2026-12-23 |
| page-load | Prerender limits, `prerenderingchange`, `activationStart`, when it is off | https://developer.chrome.com/docs/web-platform/prerender-pages | 2026-12-23 |
| page-load | Safari 27.3 has speculation rules with prefetch, without prerender | MDN data | 2026-12-23 |
| page-load | Font preload ignores `unicode-range`; self-hosting is not always faster; subsetting | https://web.dev/articles/font-best-practices | 2026-12-23 |
| page-load | Font preload without `crossorigin` downloads twice | Own test in Chromium: 2 downloads without, 1 with. Also https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preload | 2026-12-23 |
| page-load | The subset tool drops `tnum`, `onum`, `case`, `ss01` by default | https://fonttools.readthedocs.io/en/latest/subset/index.html ; own test with fontTools 4.66.1 on five fonts | 2026-12-23 |
| page-load | A subset is a changed font under the Open Font License | https://openfontlicense.org/ofl-faq/ (question 2.6) | 2026-12-23 |
| runtime | INP definition, what counts, 104 ms default and 16 ms lowest threshold | https://web.dev/articles/inp | 2026-12-23 |
| runtime | Three parts of an interaction and their fixes | https://web.dev/articles/optimize-inp | 2026-12-23 |
| runtime | Yielding, about 50 ms batches, `forEach` does not wait | https://web.dev/articles/optimize-long-tasks | 2026-12-23 |
| runtime | `scheduler.yield` is missing in Safari | MDN data | 2026-12-23 |
| runtime | Click timing: plain 312 ms, `await null` 312 ms, yield or timer under 16 ms; 800 ms request not seen by INP; `forEach` 312 ms against `for...of` 64 ms; `afterPaint` helper under 16 ms | Own tests in Chromium with the helpers as printed in the file | 2026-12-23 |
| runtime | Frames stop in hidden tabs | https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame | 2026-12-23 |
| runtime | Long animation frame fields and limits | https://developer.chrome.com/docs/web-platform/long-animation-frames | 2026-12-23 |
| runtime | Forced layout: 2,000 rows 1,297 ms against 7 ms | Own test in Chromium, median of 7 | 2026-12-23 |
| runtime | CSS variable cost with about 10,000 elements | Own test in Chromium, 60 frames each | 2026-12-23 |
| runtime | `content-visibility` rules | https://web.dev/articles/content-visibility | 2026-12-23 |
| runtime | `will-change` only for a proven problem | https://web.dev/articles/animations-guide | 2026-12-23 |
| runtime | Heap comparison before and after an action and its reverse; collect garbage first | https://developer.chrome.com/docs/devtools/memory-problems/heap-snapshots , https://developer.chrome.com/docs/devtools/memory-problems | 2026-12-23 |
| caching | `Authorization` rule, guessed lifetime, `Set-Cookie`, `private`, `no-cache`, `no-store`, `s-maxage` | https://www.rfc-editor.org/rfc/rfc9111.html (sections 3.5, 4.2.2, 4.2.4, 5.2.2, 7.3) | 2026-12-23 |
| caching | `s-maxage` turns off `stale-while-revalidate` | https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.10 , https://developers.cloudflare.com/cache/concepts/cache-control/ | 2026-12-23 |
| caching | CloudFront stores a `no-store` answer when the minimum TTL is above 0 | https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html | 2026-12-23 |
| caching | `CDN-Cache-Control` comes before `Cache-Control` at caches that support it | https://www.rfc-editor.org/rfc/rfc9213 | 2026-12-23 |
| caching | A CDN can store by file extension, ignore `Vary` until configured, and override origin headers | https://developers.cloudflare.com/cache/concepts/default-cache-behavior/ , https://developers.cloudflare.com/cache/concepts/vary/ | 2026-12-23 |
| caching | Old value stored after a delete; many misses at once; a cache can refuse a late store | "Scaling Memcache at Facebook", section 3.2.1: https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf | 2026-12-23 |
| caching | Race gives old data, versioned key gives new; delete inside the transaction gives old, after commit gives new; 500 readers make 500 queries, shared load 1; a stored failed promise repeats the error; hung cache 5,042 ms against 90 ms; random lifetime spreads 1,000 expiries from 1,000 to 24 in the worst second | Own Node.js simulations | 2026-12-23 |
| caching | The two-user test finds a planted leak | Own test with `scripts/cache-leak.mjs` against a local server: with `--only-a`, a shared copy with `public, max-age=60` gives LEAK and exit 1, `private, no-store` gives clear and exit 0; without `--only-a` the same leak gives CHECK and exit 0 | 2026-12-23 |
| ai-calls | Exact start match, order of parts, what breaks it, minimum sizes, write and read cost, life, parallel calls | https://platform.claude.com/docs/en/build-with-claude/prompt-caching , https://developers.openai.com/api/docs/guides/prompt-caching , https://ai.google.dev/gemini-api/docs/caching | 2026-12-23 |
| ai-calls | 10-minute timeout and 2 retries in client libraries; no retry after a stream starts | https://github.com/anthropics/anthropic-sdk-typescript , https://github.com/openai/openai-node , https://platform.claude.com/docs/en/api/errors | 2026-12-23 |
| ai-calls | `retry-after`, spending limit 429, sudden rise 429 | https://platform.claude.com/docs/en/api/rate-limits , https://developers.openai.com/api/docs/guides/rate-limits | 2026-12-23 |
| ai-calls | Output limit includes reasoning tokens; check the status; measure first visible text, median and p95 | https://developers.openai.com/api/docs/guides/latency-optimization | 2026-12-23 |
| ai-calls | Batch: half price, up to 24 hours | https://platform.claude.com/docs/en/build-with-claude/batch-processing , https://developers.openai.com/api/docs/guides/batch | 2026-12-23 |
| ai-calls | Proxies, compression and CDNs hold streams; `X-Accel-Buffering: no`; `curl -N` waits for line breaks | https://nextjs.org/docs/app/guides/streaming | 2026-12-23 |
| ai-calls | Timeouts, retry counts and spending limits under Defaults | Defaults chosen by the author, not measured facts | 2026-12-23 |
| stack-nextjs | Current version 16.5.3 | npm registry, `next` dist-tags | 2026-12-23 |
| stack-nextjs | `use cache`, `use cache: remote`, `cacheLife`, tags | https://nextjs.org/docs/app/api-reference/directives/use-cache , https://nextjs.org/docs/app/api-reference/directives/use-cache-remote , https://nextjs.org/docs/app/api-reference/functions/cacheLife | 2026-12-23 |
| stack-nextjs | `updateTag`, `revalidateTag`, one-argument form deprecated, 256 characters | https://nextjs.org/docs/app/api-reference/functions/updateTag , https://nextjs.org/docs/app/api-reference/functions/revalidateTag | 2026-12-23 |
| stack-nextjs | Behavior without Cache Components; `unstable_cache` keys | https://nextjs.org/docs/app/guides/caching-without-cache-components , https://nextjs.org/docs/app/api-reference/functions/unstable_cache | 2026-12-23 |
| stack-nextjs | CDN key with `_rsc`; login checks before the CDN cache | https://nextjs.org/docs/app/guides/cdn-caching | 2026-12-23 |
| stack-nextjs | `loading.js`, boundaries on client navigation, status 200 on streamed pages | https://nextjs.org/docs/app/api-reference/file-conventions/loading , https://nextjs.org/docs/app/guides/instant-navigation , https://nextjs.org/docs/app/guides/streaming | 2026-12-23 |
| stack-nextjs | Link prefetch; Server Actions run in order | https://nextjs.org/docs/app/api-reference/components/link , https://nextjs.org/docs/app/guides/server-actions | 2026-12-23 |
| stack-nextjs | Image settings | https://nextjs.org/docs/app/api-reference/components/image | 2026-12-23 |
| stack-nextjs | Turbopack build, custom webpack stop, no route sizes, `proxy`, analyzer | https://nextjs.org/docs/app/guides/upgrading/version-16 , https://nextjs.org/docs/app/guides/package-bundling | 2026-12-23 |
| stack-nextjs | Several servers, shared handler, key, deployment id | https://nextjs.org/docs/app/guides/self-hosting | 2026-12-23 |
| stack-nextjs | React Compiler scope and setting | https://react.dev/learn/react-compiler/introduction , https://nextjs.org/docs/app/api-reference/config/next-config-js/reactCompiler | 2026-12-23 |
| caching | `private` allows the browser to store and reuse the answer at the same address, whoever is signed in | https://www.rfc-editor.org/rfc/rfc9111.html#section-4 | 2026-12-23 |
| page-load | Hide private content on `pagehide`, because the restored page shows before any check | https://web.dev/articles/bfcache | 2026-12-23 |
| ai-calls | A batch can end with part of the answers | https://developers.openai.com/api/docs/guides/batch | 2026-12-23 |
| measure | 59, 299 and 2,995 runs give a 95% chance of one run above p95, p99 and p99.9 for independent runs | Calculated: ln(0.05) / ln(p) | 2026-12-23 |
| stack-nextjs | Entries of `'use cache: remote'` outlive a deploy while the function code, the Next.js version and the variables it reads stay the same | https://nextjs.org/docs/app/api-reference/directives/use-cache-remote | 2026-12-24 |
| stack-nextjs | Next.js 17 (early 2027) removes webpack; 16 LTS until late 2028 | https://nextjs.org/blog/deprecating-webpack-support-as-nextjs-moves-to-turbopack | 2026-12-24 |
| stack-nextjs | New projects have Cache Components on | https://nextjs.org/docs/app/api-reference/cli/create-next-app | 2026-12-24 |
| stack-nextjs | File tracing, includes and excludes | https://nextjs.org/docs/app/api-reference/config/next-config-js/output | 2026-12-24 |
| stack-nextjs | `initialData` counts for each key | https://tanstack.com/query/latest/docs/framework/react/guides/initial-query-data | 2026-12-24 |
| page-load | Scripts of other companies: measure without them, remove, load late | https://web.dev/articles/optimizing-content-efficiency-loading-third-party-javascript ; Model test 2026-12-24: at least one model left it out without the file | 2026-12-24 |
