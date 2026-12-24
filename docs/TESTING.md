# Testing

## Philosophy

Tests are the primary specification of this library. Every documented behavior — chunk-boundary correctness, partial semantics, abort paths, repair reports — has an executable assertion. All tests run **offline and deterministic**: no network, no credentials, no real provider APIs, no timing dependence (timers used only for cleanup-settling sleeps with generous bounds).

## Layout

```
tests/
├── contracts/       # public API surface, error taxonomy, README quickstart
├── fixtures/        # synthetic provider events (deterministic)
├── integration/     # end-to-end pipeline behavior
├── property/        # fast-check properties
└── unit/            # per-module behavior
```

## Commands

```bash
npm test               # full suite
npm run test:coverage  # with v8 coverage and enforced thresholds
npm run test:watch    # watch mode
```

## Suite inventory

### Unit — `tests/unit/`

| File                              | What it validates                                                                                                                                                                                                                                                                                                                                                                                                                   | Why it exists                                                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `sse-parser.test.ts` (23 tests)   | Field extraction, comments, multi-`data` joining, single-space stripping, NUL-id rejection, retry parsing, dispatch-requires-data, id persistence, CRLF/CR/LF terminators, CR–LF split across chunks, trailing-CR holdback, mid-chunk line splits, BOM, `end()` flush, UTF-8 multibyte splits, `sseMessages`/`sseData` over async sources                                                                                           | SSE is the transport for three providers; WHATWG edge cases split across chunk boundaries are the highest-probability real-world failure mode. |
| `json-parser.test.ts` (39 tests)  | Complete-value matrix (scalars, nesting, escapes, surrogate pairs, raw unicode, whitespace); invalid-input matrix (24 malformed shapes with offsets); incomplete-input matrix (18 truncations); number completion at `end()`; partial-snapshot growth/stability/sharing; revision counting; depth limits                                                                                                                            | The parser is the correctness core. The incomplete/invalid classification is asserted exhaustively rather than sampled.                        |
| `validation.test.ts` (17 tests)   | Validator resolution (Zod / Standard Schema / reject); partial semantics (missing keys, wrong types at paths, nested objects, element-wise arrays, length-constraint deferral, wrapper unwrapping, unknown-key tolerance); final validation and issue mapping; async-validator rejection                                                                                                                                            | Partial validation semantics differ fundamentally from final validation; the tests pin the contract.                                           |
| `backpressure.test.ts` (11 tests) | Capacity validation; FIFO order; `fail` overflow; `block` backpressure (producer waits until consumer drains); close-then-drain; close-while-waiting; fail-while-waiting; pump eager-but-bounded; pump failure propagation; pump termination after close                                                                                                                                                                            | Resource safety under concurrency; the deadlock class of bugs (producer waiting, consumer never notifying) is explicitly covered.              |
| `repair.test.ts` (17 tests)       | Each fixer (positive, negative, edge — dangling backslash, escaped quotes inside strings, balanced input); pipeline composition; multi-fixer interactions; failure cases; no-op success on complete input; `defaultRepairPipeline` parity                                                                                                                                                                                           | Repairs transform data; every transformation must be exact and reported.                                                                       |
| `adapters.test.ts` (25 tests)     | Per-provider normalization of text/tool-call payloads (fragmented arguments reassembled), SSE data-line strings, `[DONE]`, usage-only chunks, refusal pass-through, synthesized tool-call starts, ignored event types (`ping`, `thinking`, `promptFeedback`), `message_stop` termination, protocol-error paths (non-JSON lines, malformed choices/tool_calls/parts/deltas, unknown-block `input_json_delta`, provider error events) | Adapters are the boundary to untrusted external protocols; malformed input must produce typed errors with context, never silent misparse.      |

### Integration — `tests/integration/pipeline.test.ts` (24 tests)

End-to-end behavior: partial+final event sequences with Zod; partial validation issues flowing through; passthrough without schema; `emitPartials: false`; invalid and incomplete streams; empty-channel errors; unsupported-schema fail-fast; `maxBytes` limits; tool-call selection (index / `first` / predicate); repair end-to-end (success, unrepairable failure, invalid-repair-output failure); buffered-mode parity; buffered `overflow: fail`; abort (pre-aborted, mid-stream, with the underlying read raced); consumer-break cleanup with source finalizer verification.

### Property-based — `tests/property/json-parser.test.ts` (7 tests)

| Property                   | Assertion                                                                                                                                                                        |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chunking equivalence       | For generated JSON values and random chunk-size sequences, incremental parsing yields `complete` and equals `JSON.parse` of the full text (300 runs).                            |
| Prefix safety              | No prefix of a valid JSON text is ever reported `invalid` (300 runs).                                                                                                            |
| Partial monotonicity       | Every partial snapshot is a structural subset of the final value, and snapshots grow monotonically (200 runs).                                                                   |
| Repair truncations         | For non-mid-number cuts where repair applies, the repaired value is a structural subset of the original (400 runs). Mid-number cuts are excluded by design (DECISIONS.md ADR 7). |
| Mid-number repair behavior | Documents `[-5` → `[-5]` explicitly.                                                                                                                                             |
| Tool-argument streaming    | Random OpenAI-style argument fragments reconstruct the original object end-to-end through adapter + pipeline (150 runs, async property).                                         |

The subset relation used by properties: string ⊆ string iff prefix; array ⊆ array iff elementwise; object ⊆ object iff keys-subset with recursive values; primitives by equality.

### Contracts — `tests/contracts/public-api.test.ts` (5 tests)

Exports exist and are of the right kind; error classes carry stable codes and subclass `StrictStreamError`; `createStrictStream` returns an async iterable; `NormalizedDelta` discriminants; the README quickstart example is executable and produces the documented event sequence.

## Edge cases covered

- Chunk boundaries: mid-token, mid-escape, mid-`\uXXXX`, mid-surrogate-pair, mid-CRLF, mid-UTF-8-multibyte.
- Empty and whitespace-only streams (`invalid` at `end()`).
- `feed()` after completion (whitespace tolerated, anything else invalid).
- Trailing commas, leading zeros, control characters, unbalanced containers, duplicate trailing garbage.
- Deeply nested input beyond `maxDepth`.
- Queue overflow with a paused consumer; blocked producer wake-up on drain and on close.
- Abort while a source read is pending; abort with pre-aborted signals; raced-away promise handling (no unhandled rejections — a real bug fixed during development).

## Coverage

Enforced thresholds (`vitest.config.ts`): statements 90%, functions 90%, branches 85%, lines 90%.

Current results (2026-12-23, Node v24, 202 tests):

| Metric     | Threshold | Actual |
| ---------- | --------- | ------ |
| Statements | 90%       | 94.61% |
| Branches   | 85%       | 88.52% |
| Functions  | 90%       | 93.79% |
| Lines      | 90%       | 96.01% |

No meaningful source file is excluded from coverage; `src/repair` is at 100%.

## Interpreting failures

- `JsonParseError` with `offset` context — the stream contained structurally impossible characters; not a repair candidate.
- `RepairFailedError` — stream incomplete and the repair pipeline declined (returned null) or produced non-complete output.
- `BackpressureError` — buffered mode with `overflow: 'fail'` and a consumer slower than the source.
- `StreamAbortedError` — the AbortSignal fired.

## Bugs found by this suite during development

1. Nested containers were never attached to their parent frames (`[1,[2,[3]]]` parsed to `[1]`) — caught by unit + property equivalence, root-caused to `closeContainer`.
2. Surrogate pairs combined via `String.fromCharCode` truncated the code point (`0x1F600` → `0xF600`) — caught by a unicode unit test, fixed with `fromCodePoint`.
3. Zod v4 `ZodArray.unwrap()` returned the element type, corrupting array-aware partial validation — caught by validation unit tests, fixed by type-identified unwrapping (ADR 4b).
4. SSE trailing-CR handling dispatched `data: a\r` + `\ndata: b\r\r` as two messages instead of one `a\nb` — caught by unit tests, fixed with a `pendingCr` holdback state.
5. Eager partial snapshots made `feed()` quadratic — caught by benchmark timeout, fixed with lazy revision-cached snapshots (ADR 9).
6. A raced-away abort left unhandled promise rejections — caught by vitest's unhandled-error report, fixed in `raceWithAbort`.
