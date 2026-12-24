# Architecture

## System overview

`strictstream` is a three-layer pipeline: **normalization** (provider adapters), **parsing** (incremental JSON state machine), and **orchestration** (selection, validation, repair, backpressure, cancellation).

```mermaid
flowchart TB
    subgraph L1[Layer 1 — Normalization]
        direction LR
        OA[openaiAdapter]
        AA[anthropicAdapter]
        GA[geminiAdapter]
        CA[genericAdapter]
    end

    subgraph L2[Layer 2 — Parsing]
        SSE[SseParser / Utf8ChunkDecoder]
        IJP[IncrementalJsonParser]
    end

    subgraph L3[Layer 3 — Orchestration]
        SEL[Selection]
        LIM[Limits]
        VAL[PartialValidator]
        REP[RepairPipeline]
        BUF[StreamBuffer optional]
    end

    SRC[Provider source<br/>SDK chunks / SSE bytes] --> L1
    L1 -->|NormalizedDelta| BUF
    BUF -->|lazy: direct pull| SEL
    L1 -->|lazy: direct pull| SEL
    SEL --> LIM --> IJP
    IJP -->|revision bump| VAL --> EV1[partial event]
    IJP -->|end incomplete| REP --> IJP2[fresh parser] --> EV2[repaired-final event]
    IJP -->|end complete| VALF[final validation] --> EV3[final event]
```

## Module boundaries and dependency rules

```mermaid
flowchart LR
    index[index.ts] --> pipeline[core/pipeline]
    index --> sse[core/sse-parser]
    index --> json[core/json-parser]
    index --> validation[core/validation]
    index --> backpressure[core/backpressure]
    index --> repair[repair]
    index --> adapters[adapters/*]
    pipeline --> json
    pipeline --> validation
    pipeline --> backpressure
    pipeline --> repair
    adapters --> errors[core/errors]
    pipeline --> errors
    json --> errors
```

Rules:

- `core/*` never imports from `adapters/*` — the pipeline is provider-neutral and consumes `NormalizedDelta` only.
- `repair/` depends only on `json-parser` (to verify completeness) and `types`.
- `adapters/*` depend only on `errors` and a shared `decode.ts` helper — never on the pipeline or each other.
- No module in the package performs network I/O or touches `process.env`.

## Incremental JSON parser (core)

A character-level pushdown automaton with explicit states:

```
before-root ─→ expect-value ─→ { expect-key ⇄ after-key ⇄ expect-value }
                   │                     (object loop: key, ':', value, ',', '}')
                   ├─→ in-string ⇄ in-escape → in-unicode-escape
                   ├─→ in-number
                   └─→ in-literal
after-value (',' or close) ─→ expect-key / expect-value
after-root (only whitespace allowed)
```

Key invariants:

1. **Every completed value bumps `revision`** — the pipeline emits partial events only on revision change, so unchanged snapshots are never recomputed.
2. **`partial` contains only completed values.** Unterminated strings, un-terminated numbers, and keys without values are structurally invisible to the snapshot.
3. **Classification**: `invalid` means _no possible continuation could ever be valid_ (e.g. `trux`, `01`, control chars in strings); `incomplete` means more input may complete the value (e.g. `{"a":`, `"abc`, `tru`). The distinction is what makes repair and streaming correct.
4. **Numbers** are validated with a prefix grammar while accumulating (`-?(0|[1-9]\d*)?(\.\d*)?([eE][+-]?\d*)?`) and a full grammar on termination — so `12.` stays incomplete, `12e` stays incomplete, `1e+` incomplete, but `012` is invalid the moment the `1` arrives.
5. **Surrogate pairs** across `\uXXXX` escapes are combined (`String.fromCodePoint`, not `fromCharCode` — a real bug found and fixed during development); lone surrogates are kept to match `JSON.parse`.
6. **Snapshots are lazy and revision-cached**: `feed()` is O(chunk); a snapshot is built only when `.partial` is read, and cached per revision. Snapshots shallow-clone the active container chain; completed siblings are shared immutably.

## Pipeline flow (createStrictStream)

```mermaid
sequenceDiagram
    participant C as Consumer
    participant P as Pipeline (runStream)
    participant S as Source/Buffer
    participant J as IncrementalJsonParser
    participant V as Validator
    participant R as Repair

    loop for each delta
        C->>P: next()
        P->>S: next delta (raced against AbortSignal)
        S-->>P: NormalizedDelta
        alt delta matches selection
            P->>J: feed(fragment) (+ maxBytes check)
            alt invalid
                P-->>C: throw JsonParseError
            else revision changed
                P->>V: validatePartial(snapshot)
                P-->>C: partial event
            end
        end
    end
    S-->>P: done
    P->>J: end()
    alt complete
        P->>V: validateFinal(value)
        P-->>C: final event (or ValidationFailedError)
    else incomplete & repair configured
        P->>R: apply(raw buffer)
        R-->>P: { text, repairs }
        P->>J: re-parse repaired text
        P-->>C: repaired-final event
    else incomplete & no repair
        P-->>C: throw JsonParseError
    end
    P->>S: return() — cleanup, buffer close
```

## Cancellation and error paths

- Every source read is wrapped in `raceWithAbort`: the read races an `AbortSignal`; a stalled source cannot block cancellation. The raced-away promise is kept handled to avoid unhandled rejections.
- Consumer `break` triggers the generator's `finally`: the buffer is closed (waking blocked producers), and the source iterator's `return()` runs adapter cleanup.
- Buffered-mode pump failures (source errors, `BackpressureError` from `overflow: 'fail'`) are surfaced to the consumer through `next()` rejections — no error swallowing.

## Validation layer

`resolveValidator(schema)` picks a validator at stream creation (fail-fast for unsupported schema types):

- **Zod path** (`supportsPartial: true`): a structural walker — object shapes recurse by key; arrays validate element-wise (length constraints intentionally deferred); optional/nullable/default/catch wrappers are unwrapped via _type-identified_ unwrapping (Zod v4's `ZodArray.unwrap()` returns the _element_, so a blind unwrap chain would corrupt array detection — a real Zod 4 behavior discovered during development and handled explicitly).
- **Standard Schema path** (`supportsPartial: false`): final validation only, per the spec. Async validators are rejected deterministically (the pipeline is synchronous by design).

## Repair layer

Fixers are pure `(buffer) → { text, action } | null` functions. The default pipeline orders them `closeUnterminatedStrings → removeTrailingComma → closeOpenContainers` (string-closing first so container scanning is not confused by open strings). At most two passes run; the result must re-parse as a complete value; every action is reported in `repairs`.

## Storage & concurrency notes

There is no storage and no shared mutable state across streams: every `createStrictStream` call creates an isolated parser, validator closure, and (in buffered mode) queue. This makes streams trivially parallelizable — concurrency is bounded by the caller.
