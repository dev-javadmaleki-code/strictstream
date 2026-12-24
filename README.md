# strictstream

**Provider-neutral streaming infrastructure that turns fragmented LLM responses into validated, typed partial objects — without waiting for the entire response.**

[![CI](https://github.com/dev-javadmaleki-code/strictstream/actions/workflows/ci.yml/badge.svg)](https://github.com/dev-javadmaleki-code/strictstream/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> Part of the [ai-engineering-portfolio](https://github.com/dev-javadmaleki-code/ai-engineering-portfolio) collection.

`strictstream` converts streaming LLM output (OpenAI, Anthropic, Gemini, or custom sources) into incrementally validated objects using a stateful, character-level incremental JSON parser. As a structured response streams in, you receive **partial value trees** as soon as their entries complete, followed by a fully schema-validated final value.

- **Zero runtime dependencies** — pure TypeScript on native Node.js APIs; `zod` is an _optional_ peer dependency.
- **Typed partials** — see completed entries of an object while the rest is still streaming.
- **Schema-agnostic validation** — Zod (v3.24+/v4, with deep partial validation) or any [Standard Schema v1](https://standardschema.dev) schema (final validation).
- **Explicit, bounded repair** — truncated streams can be repaired through observable, local fixers; never silently.
- **Backpressure by design** — lazy pull-based iteration by default, or an eager bounded queue with `block`/`fail` policies.
- **Cancellation-safe** — `AbortSignal` support that unblocks stalled sources; cleanup runs on consumer `break`.

## Table of contents

1. [The engineering problem](#the-engineering-problem)
2. [Why it matters in AI engineering](#why-it-matters-in-ai-engineering)
3. [Core capabilities](#core-capabilities)
4. [Architecture](#architecture)
5. [Module overview](#module-overview)
6. [Installation](#installation)
7. [Usage examples](#usage-examples)
8. [Public API](#public-api)
9. [Selection: text vs tool calls](#selection-text-vs-tool-calls)
10. [Partial validation semantics](#partial-validation-semantics)
11. [Repair architecture](#repair-architecture)
12. [Backpressure and buffering](#backpressure-and-buffering)
13. [Cancellation and abort](#cancellation-and-abort)
14. [Resource limits](#resource-limits)
15. [Error handling](#error-handling)
16. [SSE parsing](#sse-parsing)
17. [Testing architecture](#testing-architecture)
18. [Coverage results](#coverage-results)
19. [Benchmarks](#benchmarks)
20. [Security considerations](#security-considerations)
21. [Known limitations](#known-limitations)
22. [Future improvements](#future-improvements)
23. [Contributing](#contributing)
24. [References](#references)

## The engineering problem

LLM providers stream responses incrementally over Server-Sent Events or WebSocket protocols. When the model is asked for **structured output** (JSON objects or tool-call arguments), that JSON arrives fragmented:

- OpenAI delivers `tool_calls[].function.arguments` in arbitrary fragments that can split tokens, escape sequences, and even surrogate pairs.
- Anthropic streams `input_json_delta.partial_json` fragments per input key.
- Gemini transmits `functionCall.args` as a complete object inside a part, adjacent to streamed text parts.

Applications that need to _react_ to structured output mid-stream (rendering progress, validating arguments as they arrive, cancelling a wrong tool call early) face three sub-problems:

1. **Reassembly**: buffer and concatenate fragments per tool call / message.
2. **Incremental parsing**: `JSON.parse` requires the entire document; naive partial parsing is a correctness trap (an unterminated string or truncated number is not an error — it is an incomplete state).
3. **Validation**: schemas describe the _final_ value; partial trees need different semantics (missing keys are expected, arrays are still growing).

`strictstream` solves all three behind one provider-neutral, async-iterable API.

## Why it matters in AI engineering

- **Time-to-first-insight**: agents can act on validated partial arguments (e.g. a tool name plus first arguments) instead of blocking on the full response — measured at **~24 µs to first partial value** for typical shapes (see [Benchmarks](#benchmarks)).
- **Correctness under fragmentation**: distinguishing _incomplete_ from _invalid_ is the difference between waiting one more chunk and failing the whole request.
- **Cost control**: early schema violations can abort generation early (via `AbortSignal`) instead of paying for a full completion that will be discarded.
- **Provider neutrality**: one pipeline for OpenAI, Anthropic, Gemini, OpenAI-compatible gateways, and custom transports.

## Core capabilities

| Capability                                                  | Where                                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| Incremental, stateful JSON parsing with partial value trees | `IncrementalJsonParser`                                                |
| WHATWG-compliant SSE parsing incl. CRLF/CR/BOM/UTF-8 splits | `SseParser`, `Utf8ChunkDecoder`, `sseMessages`                         |
| Provider adapters (OpenAI, Anthropic, Gemini, generic)      | `openaiAdapter`, `anthropicAdapter`, `geminiAdapter`, `genericAdapter` |
| Partial + final schema validation (Zod, Standard Schema)    | `resolveValidator`                                                     |
| Explicit repair pipelines with observable reports           | `repairPipeline`, `defaultRepairPipeline`                              |
| Bounded queue with backpressure                             | `StreamBuffer`                                                         |
| Abort/cancellation-safe async pipelines                     | `createStrictStream`                                                   |
| Resource limits (max bytes, max depth)                      | `limits.maxBytes`, parser `maxDepth`                                   |

## Architecture

```mermaid
flowchart LR
    subgraph Sources[Provider sources]
        O[OpenAI SSE / SDK chunks]
        A[Anthropic events]
        G[Gemini chunks]
        C[Custom async iterable]
    end

    subgraph Normalization[Adapters]
        OA[openaiAdapter]
        AA[anthropicAdapter]
        GA[geminiAdapter]
        CA[genericAdapter]
    end

    O --> OA
    A --> AA
    G --> GA
    C --> CA

    OA & AA & GA & CA -->|NormalizedDelta stream| SEL[Selection<br/>text or tool call]

    subgraph Pipeline[createStrictStream]
        SEL --> LIMITS[Limits check<br/>maxBytes]
        LIMITS --> PARSER[IncrementalJsonParser<br/>state machine]
        PARSER -->|revision change| PARTIAL[partial event<br/>+ partial validation]
        PARSER -->|end of source| FINAL[final validation]
        FINAL -->|incomplete| REPAIR[Repair pipeline<br/>bounded, observable]
        REPAIR --> FINAL2[repaired-final event]
    end

    PARTIAL --> CONSUMER[Consumer<br/>for await...of]
    FINAL --> CONSUMER
    FINAL2 --> CONSUMER
```

Full data flow, internal interfaces, and error paths are documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Module overview

| Module                     | Responsibility                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/core/json-parser.ts`  | Character-level incremental JSON state machine; partial snapshots; incomplete/invalid/complete classification. |
| `src/core/sse-parser.ts`   | WHATWG-conformant SSE line parser, streaming UTF-8 decoder, source helpers.                                    |
| `src/core/validation.ts`   | Zod and Standard Schema adapters; structural partial-validation walker.                                        |
| `src/core/backpressure.ts` | Bounded FIFO queue with `block`/`fail` overflow policies and a pump for eager sources.                         |
| `src/core/pipeline.ts`     | Stream orchestration: selection, limits, partial/final events, repair, abort racing.                           |
| `src/core/errors.ts`       | Typed error taxonomy with stable codes and structured context.                                                 |
| `src/adapters/*`           | Provider-specific → normalized delta translation, with protocol validation.                                    |
| `src/repair/index.ts`      | Deterministic local fixers (quotes, commas, containers) and the bounded pipeline.                              |
| `src/types.ts`             | Public types, vendored Standard Schema v1 interfaces.                                                          |

## Installation

```bash
npm install strictstream
# optionally, for schema validation:
npm install zod
```

Requirements: Node.js ≥ 20. No runtime dependencies.

## Usage examples

Runnable examples live in [`examples/`](examples/) (plain Node ESM, run against the built package):

```bash
npm run build
node examples/basic-usage.mjs
node examples/tool-call-arguments.mjs
node examples/repair.mjs
```

### Streaming a validated object from text output

```ts
import { z } from 'zod'
import { createStrictStream, openaiAdapter, sseData } from 'strictstream'

const schema = z.object({
  location: z.string(),
  temperature: z.number(),
})

// `sseData` converts an SSE chunk source into data-line strings.
const stream = createStrictStream({
  adapter: openaiAdapter(sseData(fetchBodyChunks)),
  schema,
})

for await (const event of stream) {
  if (event.type === 'partial') {
    // event.validation === null → schema does not support partial validation,
    // or no schema was provided. Partial values are NOT final results.
    console.log('partial:', event.value)
  }
  if (event.type === 'final') {
    // Fully validated, typed: { location: string; temperature: number }
    console.log('validated:', event.value)
  }
}
```

### Parsing fragmented tool-call arguments

```ts
import { createStrictStream, openaiAdapter } from 'strictstream'

const stream = createStrictStream({
  adapter: openaiAdapter(openaiSdkStream), // from client.chat.completions.create({ stream: true })
  select: { toolCall: 'first' }, // or: 0, 1, or (call) => call.name === 'get_weather'
  schema: weatherArgsSchema,
  limits: { maxBytes: 8_192 },
})

for await (const event of stream) {
  if (event.type === 'partial') renderProgress(event.value)
  if (event.type === 'final') executeTool(event.value)
}
```

### Repairing a truncated stream (explicit, never silent)

```ts
import { createStrictStream, defaultRepairPipeline } from 'strictstream'

const stream = createStrictStream({
  adapter,
  repair: defaultRepairPipeline, // or repairPipeline([closeUnterminatedStrings, ...])
})

for await (const event of stream) {
  if (event.type === 'repaired-final') {
    console.log('value:', event.value)
    console.log('applied repairs:', event.repairs)
    // [{ fixer: 'close-open-containers', action: 'appended "}" to close open containers' }]
  }
}
```

## Public API

The complete surface is exported from the package root (`src/index.ts`):

- **Pipeline**: `createStrictStream(options)`
- **Parsers**: `IncrementalJsonParser`, `parseJsonIncrementally`, `SseParser`, `Utf8ChunkDecoder`, `decodeUtf8Chunks`, `sseMessages`, `sseData`
- **Adapters**: `openaiAdapter`, `anthropicAdapter`, `geminiAdapter`, `genericAdapter`
- **Validation**: `resolveValidator`
- **Backpressure**: `StreamBuffer`
- **Repair**: `repairPipeline`, `defaultRepairPipeline`, `closeUnterminatedStrings`, `removeTrailingComma`, `closeOpenContainers`
- **Errors**: `StrictStreamError` and subclasses (see [Error handling](#error-handling))
- **Types**: `StrictStreamEvent`, `NormalizedDelta`, `StrictStreamOptions`, `StandardSchemaV1`, etc.

Every public function has TSDoc; the generated `.d.ts` ships with the package.

## Selection: text vs tool calls

`select` controls which payload is parsed:

- `'text'` (default) — concatenates all text deltas.
- `{ toolCall: 0 | 1 | ... }` — parses the arguments of the tool call with that index (index order as the adapter normalizes it: OpenAI `tool_calls[].index`, Anthropic block order, Gemini part order).
- `{ toolCall: 'first' }` — the first tool call observed.
- `{ toolCall: (call) => boolean }` — first tool call matching a predicate over `{ index, id?, name? }`.

Deltas from other tool calls (or text, in tool mode) are ignored — no cross-contamination between calls.

## Partial validation semantics

A `partial` event fires **only when a new value completes** (tracked by the parser's revision counter). The exposed value contains **only fully-parsed entries**: an unterminated string, a number awaiting its terminator, or an object key without a value are deliberately _not_ exposed — exposing them would present incomplete data as a validated value.

With a Zod schema, partial validation walks the partial tree against the schema structure:

- present values are checked at their paths (`{ age: 'x' }` → issue at `["age"]`);
- missing keys are expected and ignored;
- arrays are validated **element-wise**, so length constraints (`.min(3)`) do not flag an array that is simply still streaming;
- unknown keys are not flagged during partial validation (final validation enforces exact schema semantics);
- wrappers (`optional`, `nullable`, `default`, `catch`) are unwrapped.

With a plain Standard Schema validator, `validation` is `null` on partial events — partial validation is not part of that spec; final validation always applies.

## Repair architecture

When a source ends while the parser is **incomplete**, the pipeline (if configured with `repair`) applies a repair pipeline:

1. Fixers run sequentially; the cycle repeats at most twice (bounded).
2. The repaired text must parse as a _complete_ JSON value, otherwise `RepairFailedError`.
3. The repaired value is fully schema-validated.
4. The event is `repaired-final` and carries a `repairs` report — every transformation is observable, and the value is never presented as originally valid.

Built-in fixers: `closeUnterminatedStrings` (handles dangling escape backslashes), `removeTrailingComma`, `closeOpenContainers`. The core **never performs network I/O**; provider-based or "re-ask" repair strategies can be implemented as custom `RepairPipeline`s by the application.

## Backpressure and buffering

- **Default (lazy)**: the pipeline pulls one delta at a time from the source. Memory use is O(fragment); the source's own pace follows the consumer — natural backpressure with zero buffering.
- **Buffered** (`buffer: { capacity, overflow }`): an eager pump fills a bounded `StreamBuffer`.
  - `overflow: 'block'` — the pump waits for the consumer (recommended).
  - `overflow: 'fail'` — `BackpressureError` as soon as the queue is full.
  - A `drop` policy is intentionally **not** offered: dropping fragments of a structured stream silently corrupts the parsed output.

## Cancellation and abort

- Pass an `AbortSignal`; stalled sources cannot block cancellation (the pipeline races every source read against the signal).
- Aborting raises `StreamAbortedError` from the consumer's `next()`.
- `break`ing out of `for await` runs the pipeline's cleanup, which closes the buffer and returns the underlying source iterator (adapter generators run their `finally` blocks).

Cancellation is best-effort at the source boundary: an async iterable that never settles on `return()` will keep its own resources; pass abortable sources (e.g. `fetch` bodies with their own signals) for hard guarantees. See [docs/DECISIONS.md](docs/DECISIONS.md) ADR 5.

## Resource limits

- `limits.maxBytes` — caps accumulated characters per stream; exceeding throws `StreamLimitError`. Protects against unbounded memory growth from hostile or misbehaving streams.
- `IncrementalJsonParser({ maxDepth })` — caps container nesting (default 512) to prevent stack exhaustion from deeply nested input such as `[[[[…`.

## Error handling

All errors extend `StrictStreamError` with a stable `code` and structured `context` (no credentials, no raw prompt content):

| Error                    | Code                 | When                                                                |
| ------------------------ | -------------------- | ------------------------------------------------------------------- |
| `ProviderProtocolError`  | `PROVIDER_PROTOCOL`  | Malformed provider chunk/event shapes.                              |
| `JsonParseError`         | `JSON_PARSE`         | Invalid characters, or incomplete stream without repair.            |
| `ValidationFailedError`  | `VALIDATION_FAILED`  | Final value fails the schema; carries `issues`.                     |
| `StreamAbortedError`     | `STREAM_ABORTED`     | AbortSignal fired.                                                  |
| `BackpressureError`      | `BACKPRESSURE`       | Bounded buffer overflow in `fail` mode.                             |
| `StreamLimitError`       | `STREAM_LIMIT`       | `maxBytes` exceeded.                                                |
| `RepairFailedError`      | `REPAIR_FAILED`      | Repair could not produce a complete value.                          |
| `UnsupportedSchemaError` | `UNSUPPORTED_SCHEMA` | Schema is neither Zod nor Standard Schema (fails fast at creation). |

The parser itself never throws for invalid input — it reports `{ status: 'invalid', error, errorOffset }` so callers can decide.

## SSE parsing

`SseParser` implements the WHATWG event-stream algorithm: `event`/`data`/`id`/`retry` fields, comments, unknown-field tolerance, single-leading-space stripping, NUL-containing id rejection, multi-line `data` joining, CRLF/LF/CR terminators (including CR–LF pairs split across chunks), BOM handling, and the persistent-id behavior across dispatches. `Utf8ChunkDecoder` reassembles multi-byte UTF-8 sequences split across byte-chunk boundaries via `TextDecoder` in streaming mode.

## Testing architecture

The suite runs fully offline with deterministic fixtures. See [docs/TESTING.md](docs/TESTING.md) for the full breakdown.

```bash
npm test              # vitest run
npm run test:coverage # with v8 coverage + thresholds
```

- **Unit** — parser state machine (valid/invalid/incomplete matrices), SSE spec cases, adapters per provider, validation walker, buffer, repair fixers.
- **Integration** — end-to-end pipelines: adapters → selection → validation → repair; buffered/lazy parity; abort, cancellation, limits.
- **Property-based** (fast-check) — chunking equivalence with `JSON.parse` over generated JSON values; prefix safety (a prefix of valid JSON is never `invalid`); partial-snapshot subset monotonicity; repair truncation subsets; tool-fragment reconstruction end-to-end.
- **Contract** — public API surface, error taxonomy, README quickstart as an executable test.

## Coverage results

Measured with `@vitest/coverage-v8` at commit time (2026-12-23, Node 24, 202 tests):

| Metric     | Threshold | Actual     |
| ---------- | --------- | ---------- |
| Statements | 90%       | **94.61%** |
| Branches   | 85%       | **88.52%** |
| Functions  | 90%       | **93.79%** |
| Lines      | 90%       | **96.01%** |

Thresholds are enforced in CI (`vitest run --coverage` fails below them).

## Benchmarks

Measured on the CI/development machine with `npm run bench` (tinybench; warm-up 10 iterations, 500 ms windows; payloads are synthetic nested JSON). Reproduce with `npm run build && npm run bench`.

| Benchmark                                     | ops/sec | avg (ms) | p99 (ms) |
| --------------------------------------------- | ------: | -------: | -------: |
| `JSON.parse` full buffer (200 KB)             |     813 |     1.24 |     1.80 |
| Incremental parse, 1024-char chunks (200 KB)  |     172 |     6.66 |    22.38 |
| Incremental parse, 16-char chunks (200 KB)    |      92 |    12.88 |    29.91 |
| Incremental parse, 1-char chunks (200 KB)     |      11 |    95.06 |   115.65 |
| Chars → first partial, 16-char chunks (20 KB) |  48 515 |    0.024 |    0.044 |
| Raw parser, 50 KB in 32-char chunks           |     542 |     2.32 |    17.21 |
| Lazy pipeline, 50 KB in 32-char deltas        |      35 |    29.83 |    61.58 |
| Buffered pipeline (capacity 16), same         |      35 |    28.79 |    30.37 |

Memory (2 MB payload): `JSON.parse` ≈ 5.4 MB heap delta vs incremental ≈ 11.7 MB (retained partial tree plus parse state). Methodology, environment notes, and interpretation limits: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Security considerations

Summarized here; full notes in [docs/SECURITY.md](docs/SECURITY.md):

- No secrets are ever embedded in errors or events; API keys never pass through this library.
- Untrusted stream handling: `maxBytes` and `maxDepth` bound memory and stack usage; a hostile stream cannot force unbounded buffering.
- Repair is deterministic, local, and reported — it cannot invent data beyond closing already-opened structures/strings.
- The library performs no network I/O; egress is entirely the application's concern.

## Known limitations

1. **Gemini tool arguments arrive complete** (per current API shape); the adapter normalizes them to a single fragment — partial events for Gemini tool calls are all-or-nothing.
2. **Anthropic `thinking_delta`/`signature_delta` are ignored** by design (reasoning content is not structured output).
3. **Mid-number truncation repair** produces the truncated number (`"[-5"` from `"[-5e-324]"` → `[-5]`), which is not a prefix-subset of the original — documented in [docs/DECISIONS.md](docs/DECISIONS.md) ADR 7 and excluded from the repair property test by design.
4. **Zod partial validation** ignores length constraints on still-growing arrays and unknown keys; final validation is always exact.
5. **Async Standard Schema validators are rejected** — the pipeline is synchronous by design; wrap async schemas at the boundary.
6. **Cancellation is best-effort at the source** — a source that never settles keeps its own resources; use abortable transports.
7. The parser keeps lone UTF-16 surrogates (matching `JSON.parse`) rather than rejecting them as RFC 8259 suggests.

## Future improvements

- Streaming JSON Patch (RFC 6902) deltas instead of full partial snapshots for very large trees.
- A `TextDecoderStream`-based Web Streams adapter for `ReadableStream` sources.
- Optional LangChain.js adapter (e.g. an `ObjectGenerationPipeline` compatible with `Runnable` streams).
- Grammar-constrained parsing mode (streaming jsonschema subset checking).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). All changes must keep `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm test -- --coverage`, and `npm run build` green.

## LangChain.js adapter (optional)

LangChain streaming responses (`AsyncIterable<AIMessageChunk>` — the shape
`model.stream()` and LangGraph nodes produce) can feed the strictstream
pipeline directly, via a subpath export:

```bash
npm install strictstream @langchain/core   # peer dependency, optional
```

```ts
import { createStrictStream } from 'strictstream'
import { langchainAdapter } from 'strictstream/langchain'

const source = model.stream(prompt) // AIMessageChunk stream
const events = createStrictStream({
  adapter: langchainAdapter(source),
  schema, // partial validation + repair
})
```

The adapter maps text deltas to `text-delta` events and `tool_call_chunks`
to `tool-call-start` / `tool-call-delta` events (preserving indices), so
incremental JSON parsing, partial validation and the repair pipeline all
work on LangChain models unchanged. It is **optional**: `@langchain/core`
is an optional peer dependency — the core package stays dependency-free.
Tested (5 cases) against the real `@langchain/core` interfaces.

## References

- OpenAI — Chat streaming API: <https://platform.openai.com/docs/api-reference/chat/streaming>
- Anthropic — Message streaming & `input_json_delta`: <https://docs.claude.com/en/api/streaming>
- Google — Gemini `streamGenerateContent`: <https://ai.google.dev/api/generate-content>
- WHATWG — Server-sent events algorithm: <https://html.spec.whatwg.org/multipage/server-sent-events.html>
- Standard Schema v1: <https://standardschema.dev>
- Zod: <https://zod.dev>
- RFC 8259 (JSON): <https://www.ietf.org/rfc/rfc8259.txt>
- fast-check: <https://fast-check.dev>
- Vitest: <https://vitest.dev>

## License

[MIT](LICENSE) © 2026 dev-javadmaleki-code
