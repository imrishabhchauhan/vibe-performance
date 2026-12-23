---
name: cpu-memory
owns: [CPU profiles, hot loops, data layout, blocking the event loop, worker hand-off, server memory leaks, container memory limits]
open_when: "a profile shows time in your own code, one request slows all others, or server memory grows until a restart"
not_here: {slow clicks and browser memory leaks: runtime, waiting on queries: database, waiting on other services: resilience}
---
# CPU and memory

## Decide
1. **CPU or waiting?** Compare CPU time with elapsed time for the same request. CPU under about half of elapsed means it mostly waits: leave this file.
2. **Is there a hot spot?** Profile the real job with real data size. No function above about 5% of the total means there is nothing to fix here. Say so and stop.
3. **Do less before you do it faster:** fewer rows, fewer columns, no repeated parse, one pass for ten. Then the algorithm. Then the data layout.
4. **Leave it alone** when the loop has a few hundred items, runs in a job nobody waits for, or the gain is smaller than the noise.

## Traps
**Speed**
- Flat numeric arrays do not always win. In Node 24, summing one field of 1,000,000 objects took 8.0 ms and a `Float64Array` 8.4 ms. The same objects in shuffled order took 47 ms. Layout pays when access is random; test it on your data first.
- Dense whole-number keys: `Map.get` 89 ms per million, array index 2 ms (Node 24).
- `localeCompare` inside a sort: 871 ms for 200,000 strings; one shared `Intl.Collator`: 517 ms.
- A worker thread does not help when it sends a big object back. The main thread still rebuilds it: 321 ms blocked, against 387 ms to parse the same 19 MB there. Return a small result, or transfer the bytes [16 ms].
- On a single-threaded server, one 300 ms loop delays every open request by up to 300 ms. Watch the event loop delay (Node: `monitorEventLoopDelay`), not only CPU.
- Node's file, `dns.lookup`, compression and password hashing calls share 4 threads by default. Slow hashing can delay file reads and DNS.
- A nested pattern such as `(\w+\s?)*$` on user text: 26 characters 0.4 s, 30 characters 7 s. Limit the input length and rewrite the pattern.
- Order of adding floats changes the last digits. Do not reorder or run in parallel a sum of money kept in floats.

**Memory**
- Growth is not yet a leak. A runtime uses the room it has. It is a leak when memory **after a forced collection** rises with each equal round of requests.
- Process memory grows but the heap is flat: look at buffers, native libraries (images, PDF) and allocator fragmentation. A heap snapshot will not show it.
- A small slice can keep its whole parent alive. In Node, 50 slices of 30 characters from 5 MB strings kept 281 MB, and 50 buffer `subarray` views kept 250 MB. Copy the part you keep (`Buffer.from(view)`).
- Usual causes: a module-level map with no size limit, listeners or timers added per request, promises that wait forever on a call without a timeout, metric labels with user ids.
- An in-memory cache needs a limit in bytes, not only a time limit.

**Containers**
- Killed with exit code 137 and no error in the log means the container limit was hit, not the runtime's own limit. Set the runtime's limit below the container's:
  - JVM: the default maximum heap is 25% of container memory. Set `-XX:MaxRAMPercentage`.
  - Node: `--max-old-space-size` or `--max-old-space-size-percentage`. Leave room for buffers.
  - Go: `GOMEMLIMIT`, 5 to 10% below the container limit. It is not read from the container for you.
- Raising the limit moves the crash to later. It is a stopgap for a leak, not a fix.

**Tools**
- `node --cpu-prof` and similar flags write the file at a clean exit. A process killed by the platform leaves nothing.
- A heap snapshot needs about twice the heap in memory and stops the process. Take the instance out of traffic first.
- Snapshots contain user data, tokens and keys. Do not attach them to a ticket, commit them or paste them into a chat. Read them with a tool and report only counts and type names.

## Prove
- **Same output.** Run old and new code on real input and compare a hash of the results. Include empty input, one item, duplicates, non-Latin text, null, negative zero, and ties in the sort.
- **Same method.** Same machine, same data, warm runs, old and new in turns, at least 20 runs each. Use the result, so the compiler cannot remove the work. Compare with `scripts/compare.mjs`.
- **Whole request.** A loop that is 10x faster but was 3% of the request saves under 3%. Measure the request again. If it did not move, undo the change.
- **Leak test.** Warm up, force a collection, note the heap. Send N equal requests, collect, note. Repeat 4 times. A healthy run is flat [4.0, 4.0, 4.0, 4.0 MB]; a leak climbs [14.9, 25.2, 38.9, 48.9 MB]. In two snapshots, look for object counts that grew by a multiple of N.
- After the fix, run the same rounds again, and watch memory in production for longer than the old time between restarts.
