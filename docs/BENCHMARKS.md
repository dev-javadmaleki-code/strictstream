# Benchmarks

## Environment

| Item     | Value                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime  | Node.js v24.23.0 (development/CI container)                                                                                                              |
| OS       | Linux (GitHub-hosted-class container)                                                                                                                    |
| Date     | 2026-12-23                                                                                                                                               |
| Engine   | tinybench (warm-up 10 iterations, 500 ms measurement window per task)                                                                                    |
| Payloads | Synthetic nested JSON objects (user records with name/email/tags/score): 196,481 chars ("200 KB"), 49,137 chars ("50 KB"), 19,657 chars ("20 KB" prefix) |

Reproduce:

```bash
npm install
npm run build
npm run bench                      # throughput suite
node --expose-gc benchmarks/memory-report.mjs   # memory profile
```

## Throughput results (measured 2026-12-23)

| Benchmark                                       | ops/sec | avg (ms) | p99 (ms) |
| ----------------------------------------------- | ------: | -------: | -------: |
| `JSON.parse` full buffer (200 KB)               |     813 |     1.24 |     1.80 |
| Incremental parse, 1024-char chunks             |     172 |     6.66 |    22.38 |
| Incremental parse, 16-char chunks               |      92 |    12.88 |    29.91 |
| Incremental parse, 1-char chunks                |      11 |    95.06 |   115.65 |
| `parseJsonIncrementally` one-shot (200 KB)      |     177 |     6.89 |    25.41 |
| Chars → first partial, 16-char chunks (20 KB)   |  48,515 |    0.024 |    0.044 |
| Chars → first partial, 1024-char chunks (20 KB) |  36,152 |    0.034 |    0.042 |
| Raw parser, 50 KB in 32-char chunks             |     542 |     2.32 |    17.21 |
| Lazy pipeline, 50 KB in 32-char deltas          |      35 |    29.83 |    61.58 |
| Buffered pipeline (capacity 16), same input     |      35 |    28.79 |    30.37 |

## Memory results (measured 2026-12-23, 2 MB payload, `--expose-gc`)

| Scenario                                  |                                                                        Heap delta |
| ----------------------------------------- | --------------------------------------------------------------------------------: |
| `JSON.parse` full buffer                  |                                                                           5.41 MB |
| Incremental parse, 1024-char chunks       |                                                                          11.74 MB |
| Incremental parse + all partial snapshots | ~0 MB incremental over the parse (snapshots share completed subtrees; see caveat) |
| `parseJsonIncrementally` one-shot         |                                                                          11.69 MB |

**Caveat on memory measurement:** forced-GC deltas between scenarios are noisy (V8 GC timing); treat these as order-of-magnitude indicators, not exact numbers. The two consistent observations are: (1) incremental parsing retains the partial tree plus parse state, roughly 2× a single `JSON.parse` result for this payload; (2) snapshotting does not meaningfully increase retained heap because snapshots share immutable completed subtrees and are cached per revision.

## Interpretation

1. **Incremental parsing is ~5.4× the cost of `JSON.parse` for the full buffer** (6.66 ms vs 1.24 ms for 200 KB at 1 KB chunks). This is the price of stateful, chunk-boundary-safe parsing with partial trees — and it is not a like-for-like comparison: `JSON.parse` cannot emit partials, classify incomplete input, or run incrementally.
2. **Chunk size matters**: 1-char chunks (200k `feed()` calls) are ~14× slower than 1 KB chunks, driven by per-call overhead. Provider fragments are typically a few tokens (tens of chars), near the 16-char bench — ~13 ms per 200 KB stream, i.e. microseconds per fragment.
3. **Time to first partial is ~24–34 µs** — effectively free relative to network latency; the dominant factor is where the first _complete entry_ appears in the stream, not library overhead.
4. **Pipeline vs raw parser**: async iteration dominates per-delta cost (29.8 ms vs 2.3 ms for 50 KB at 32-char deltas, ~1.5k deltas). The buffered and lazy modes have statistically similar means; buffered mode shows better p99 (30 vs 62 ms) in this run because the eager pump overlaps adapter work with consumer work — but do not over-interpret single-run percentiles.

## What is intentionally _not_ claimed

- No comparison against external libraries (unverified external numbers are out of scope per the repository standards).
- No claims about production network latencies; all benchmarks are in-memory streams.
- Run-to-run variance on shared CI hardware is expected; the table above is one measured run of each task, not a minimum.

## Benchmark limitations

- `ops/sec` for the async pipeline tasks counts full stream drains; per-delta overhead is the more meaningful derived number.
- The memory script measures `heapUsed` deltas around forced GCs; V8 heap behavior (young-gen promotion, string interning) introduces noise, as noted above.
- Payload shape is one representative nested-object profile; deeply flat or heavily array-based payloads shift the snapshot cost profile.
