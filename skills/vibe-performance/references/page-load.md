---
name: page-load
owns: [largest contentful paint parts, image and script priority, lazy loading, layout shift, web fonts and subsetting, scripts of other companies, back/forward cache, prefetch and prerender]
open_when: "a page is slow to appear, jumps while it loads, ships large images, fonts or scripts, or is slow when the user goes back"
not_here: {slow clicks and scrolling: runtime, response cache headers: caching, server and region distance: infrastructure, framework settings: stack-nextjs}
---
# Page load

## Decide
1. **Find the LCP element first**, in field data and on a phone profile. It is often text, and then no image work helps. Log `entry.element` from a `largest-contentful-paint` observer.
2. **Split LCP into four parts and fix the part that is out of proportion:**

| Part | Healthy share | Usual cause | Fix |
|---|---|---|---|
| Time to first byte | about 40% | Redirects, no shared cache, slow server | Remove redirects; see `caching`, `infrastructure` |
| Wait before the image starts | under 10% | Its URL is not in the HTML: CSS background, `data-src`, client rendering; or `loading="lazy"` | `<img src>` in the HTML with `fetchpriority="high"` |
| Image download | about 40% | Too many bytes, second origin, other downloads | Correct `sizes`, page's own origin, modern format |
| Wait before it shows | under 10% | Blocking CSS or scripts, hidden until script runs, fade-in | Render it in the first HTML, visible |

   The shares are a guide to where to look, not targets. A smaller image changes nothing if the image waits for a script to show it. Download time is usually not the largest part.
3. **Then fix the way back.** About 1 in 10 desktop and 1 in 5 phone navigations are back or forward. A page the browser can restore from memory (bfcache) shows at once.
4. **Prefetch or prerender the next page** only after the page itself is fast, and only for likely, read-only links.

## Traps
**Images and priority**
- `fetchpriority="high"` does not cancel `loading="lazy"`; the image still waits for layout. Remove `lazy` from the LCP image.
- High priority works for one or two images. Give hidden carousel slides `fetchpriority="low"`.
- `srcset` with `w` sizes and no `sizes` means "as wide as the screen", so small images download large files. `sizes="auto"` works only with `loading="lazy"`, in Chrome 126+ and Firefox 150+; put a normal list after it.
- Lazy images without `width` and `height` are 0 by 0 pixels at first, so a whole gallery can count as visible and load at once.
- A CSS background image needs a preload; for several sizes use `imagesrcset` and `imagesizes` on the `<link>`.

**What the LCP score hides**
- Do not fade in the LCP element. With a CSS keyframe fade from `opacity: 0`, Chromium never counted the headline and reported a small paragraph: a good score that is wrong. With a class transition or a script that sets the final style, LCP came when the fade ended (600 ms fade: about +600 ms). A move without opacity was counted at the first paint.
- LCP stops at the first tap, key or scroll. It skips full-screen backgrounds and blurry placeholders, and an inline `<svg>` does not count.

**Scripts of other companies** (tag manager, chat, heat map, ad pixels)
- Load the page once with them blocked. The difference is their price: show it to the person who asked for them, and remove what nobody uses before you delay anything.
- Chat: a light button of your own, the widget loads on the first click. The rest: `async`, after the main content, and tracking only after consent where the law asks for it.
- A tag manager adds scripts without a release, so set the budget on the live page, not on the build.

**Layout shift**
- Shifts within 500 ms after a tap or key do not count; a tap that waits longer for the network does. Reserve the space at once.
- A lab load misses shifts later in the visit. Check lazy parts, banners and late ads by scrolling.

**Back/forward cache**
- `unload` no longer fires in Chrome (155+), and a listener for it still blocks restores in desktop Firefox. Save on `visibilitychange`, clean up on `pagehide`.
- Chrome now restores `Cache-Control: no-store` pages too, for up to 3 minutes, unless cookies change or a script request got a `no-store` answer. So signed-out users can see an old page if sign-out does not change a cookie. Hide private content on `pagehide`. On `pageshow` with `event.persisted`, show it again only after the server confirmed the session, and refresh old data; script cannot see an `HttpOnly` cookie.
- A page view counted only on `load` misses restores.
- Moves inside a single-page app do not use this cache.

**Prefetch and prerender**
- Prerender runs the page's scripts before the visit. Wait for `prerenderingchange` before you count views, play media or start timers. Measure from `activationStart`.
- Exclude every GET link that changes something: sign out, add to cart, one-time links.
- Chrome allows 10 `immediate` prerenders, but 2 for the other levels, and the newest replaces the oldest. Data saver, battery saver and low memory turn it off. Safari 27.3 has prefetch rules without prerender. Treat it as a bonus.

## Web fonts
1. Count first: which font files does this page download, and which weights, characters and features does it use? Remove unused files before you shrink any.
2. Preload one or two files used above the fold. The link needs `crossorigin`, even on your own origin, or the file downloads twice. `preload` ignores `unicode-range`, so do not preload every language file.
3. Subset large files:
   `pyftsubset Font.ttf --unicodes="U+0020-007E,U+00A0-00FF,U+2013-2014,U+2018-201D,U+2026,U+20AC" --layout-features+=tnum --flavor=woff2`
   - The tool drops `tnum`, `onum`, `case` and `ss01` to `ss20` unless you name them. Number columns then stop lining up, with no error.
   - Names and user text need more characters than your own copy. Put the rest in a second file with its own true `unicode-range`; one matching character downloads that whole file.
   - Check the license. Under the Open Font License a subset is a changed font, so it normally cannot keep a reserved font name.
4. Stop the jump when the font arrives: a fallback `@font-face` with `src: local(...)`, `size-adjust` and `ascent-override`.
5. Self-hosting is not always faster. It needs a CDN, HTTP/2 or later and long cache times.

## Defaults
- LCP image: in the HTML, `width` and `height`, `fetchpriority="high"`, no `lazy`, no fade, same origin. Images below the first screen: `loading="lazy"` with dimensions.
- Prerender level: `moderate`, same origin.

## Prove
- `node scripts/route-weight.mjs <url>` loads the page as a slow phone and shows bytes, long tasks, LCP and CLS.
- LCP element and its four parts, before and after, same phone and network profile. Fails if the element changed: then you compare two different things.
- Open the page, follow a link, press Back: `pageshow` must report `persisted: true`. Chrome's Application panel (Back/forward cache) names each reason that blocks it.
- After sign-out, press Back: no private data may show, even for a moment.
- Font change: screenshots before and after with accents, currency signs and a number column. Any changed letter shape is a failure.
