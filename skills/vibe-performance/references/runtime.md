---
name: runtime
owns: [slow clicks and typing, long tasks, giving the browser time to paint, layout and style cost, long lists, frame drops, browser memory leaks]
open_when: "the page has loaded but clicks, typing or scrolling feel slow, frames drop across the page, or the tab grows heavier the longer it stays open"
not_here: {the first load: page-load, server CPU and memory: cpu-memory, framework rendering settings: stack-nextjs}
---
# Runtime

## Decide
1. **Get the slow interaction from field data**: which element, on which device, during load or later. One slow click can set the INP of the whole visit. Then repeat it with 4x CPU slowdown.
2. **Find which of the three parts is long:**

| Part | Means | Fix |
|---|---|---|
| Input delay | Other code was running: startup scripts, timers, third parties | Load less, split long tasks, delay what is not needed |
| Processing | Your handler | Do only what changes the picture now; the rest after the paint |
| Presentation delay | Style, layout and paint after the handler | Fewer elements, no forced layout, less re-rendering |

3. **For dropped frames, find the cost before you touch the design.** Record a trace and read what fills the frame: script, style, layout, paint or compositing. Keep the motion, change how it is made. Removing an effect is the owner's decision; report it with the measured cost.
4. **For a slow list**, fetch fewer rows first, then skip work off screen, then draw only the visible rows.

## Traps
**Letting the browser paint**
- `await` on a finished promise does not let the browser paint. In a test with 300 ms of work after a text change, plain code took 312 ms to show it and `await null` also 312 ms; `scheduler.yield()` or a timer took under 16 ms.
- `await globalThis.scheduler?.yield?.()` does nothing useful in Safari, which has no `scheduler.yield`. Use a real fallback:
  ```js
  const pause = () => globalThis.scheduler?.yield ? scheduler.yield() : new Promise((r) => setTimeout(r));
  const afterPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
  ```
  `afterPaint` waits in a hidden tab, because frames stop there. Do not put saving data behind it.
- `array.forEach(async ...)` does not wait: six 50 ms steps with a pause inside still blocked for 312 ms. The same steps in `for...of` blocked for 64 ms. Pause about every 50 ms of work, not after every item.
- Splitting makes the page answer sooner, but the total work stays. For heavy work without page access, use a worker, and count the cost of copying large data to it.

**What the numbers miss**
- INP does not see waiting on the network. A click that awaited an 800 ms request showed an event time near 0, and the result came after 810 ms. Time from click to visible result yourself.
- INP counts clicks, taps and keys, not scrolling or hover.
- `event` entries under 104 ms are not reported unless you set `durationThreshold` (lowest 16).
- Long animation frames name the script and its forced layout time (`scripts[].forcedStyleAndLayoutDuration`). Chromium only. The script URL is empty for other origins unless the tag has `crossorigin`. Many long frames with a low `blockingDuration` mean too much drawing, not too much script.

**Style and layout**
- Reading a size after writing a style forces layout each time. 2,000 rows, read and write in turn: 1,297 ms. All reads, then all writes: 7 ms.
- A CSS variable set each frame on a parent restyles everything below it. With 10,000 elements: 7.7 ms a frame on the root, 10.6 ms on the container, 0.3 to 0.5 ms when registered with `@property` and `inherits: false`, 0.3 ms with `transform` set on the one element.
- `content-visibility: auto` needs `contain-intrinsic-size: auto <guess>`, or the scrollbar jumps. Reading the size of anything inside a skipped part brings the cost back. Its text stays in the page for search and screen readers; rows that a windowed list has not drawn do not.
- `will-change` gives an element its own layer, which costs memory. Add it only when a trace shows repaint, and remove it afterwards.

**Memory**
- A rising heap line is not a leak yet; the browser cleans up when it wants. Compare after forced garbage collection.
- Usual holders: listeners on `window` or `document`, timers, observers, sockets, and caches in module scope that never drop an entry. Removed elements stay alive while script holds one of them.

## Defaults
- One task: under 50 ms. Text filter over a long list: update the input at once, results after the paint.
- Windowed list: only when hundreds of complex rows are still slow after `content-visibility`. It breaks find in page and needs work for keyboard focus and screen readers.

## Prove
- Interaction: same click, same slowdown, at least 5 runs each, all three parts before and after. Fails if input delay fell but the time to the visible result did not.
- Motion: record the same 3 seconds before and after; compare frames over 50 ms and the time in style, layout and paint. Look at both: the motion must be the same.
- Leak: open the page, warm it up, take heap snapshot 1. Open and close the suspect part 10 times, take snapshot 2 and compare. Objects or detached elements that grew by 10 or a multiple of 10 are the leak. After the fix they must not grow. Snapshots contain user data and can be hundreds of megabytes: keep them local and read them with a tool, not as text.
