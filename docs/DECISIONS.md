# Design Decisions (ADRs)

Condensed architecture decision records. Each entry states the decision, the reasoning, and the accepted trade-offs. They follow the order in which they became relevant.

## ADR 1 — Pull-based lazy iteration is the default; eager buffering is opt-in

**Decision.** `createStrictStream` returns an async generator that pulls exactly one delta from the source per consumer `next()`. Eager buffering is an explicit option (`buffer: { capacity, overflow }`).

**Why.** With pull-based iteration, backpressure is structural: the source's pace cannot exceed the consumer's, with zero buffering. The bounded queue exists for callers that need decoupling (e.g. consuming two streams concurrently), and demonstrates explicit resource control.

**Trade-offs.** Buffered mode adds the pump/queue machinery and potential `BackpressureError` surface; we keep both paths small and tested for parity (identical event sequences).

## ADR 2 — No `drop` overflow policy

**Decision.** The queue supports `block` and `fail` only.

**Why.** This is a _strict_ structured-output library: dropping any fragment of a JSON stream silently corrupts the parsed value. Presenting a corrupted object as valid would be the worst failure mode this library could produce.

## ADR 3 — Partial trees expose only completed values

**Decision.** An unterminated string, a number awaiting its terminator, or a key without a value never appear in `partial`.

**Why.** A partial tree that contains half a string presents incomplete data as if it were a value — exactly what the library promises not to do. Consumers that need in-progress strings can consume raw deltas.

**Consequence.** Time-to-first-partial depends on the first _completed entry_, not the first character (benchmarked at ~24 µs after the entry completes).

## ADR 4 — Zod partial validation walks the partial tree; no schema reconstruction

**Decision.** Instead of building a "deep partial" Zod schema (`.extend` / `.partial` chains), a structural walker validates present values against sub-schemas at their paths.

**Why.** Schema reconstruction depends on constructor internals that changed between Zod 3 and 4 (shallow-only `.partial()`, removed/renamed `def` internals). Walking uses the public `.shape` / `.element` / `.unwrap()` / `safeParse` surface and degrades gracefully when a construct is not introspectable.

**Trade-offs.** Array length constraints (`.min`/`.max`/`.length`) are intentionally not applied to still-streaming arrays; unknown keys are not flagged during partial validation. Final validation always applies exact semantics.

## ADR 4b — Unwrapping must be type-identified

**Decision.** `unwrapSchema` only unwraps schemas identified as `optional` / `nullable` / `default` / `catch`.

**Why.** Zod v4's `ZodArray` also exposes `.unwrap()` — returning the _element type_. A blind unwrap chain silently converted arrays into their elements during partial validation. This was found by test failure, verified empirically, and fixed by checking `_zod.def.type` (v4) / `_def.typeName` (v3) before unwrapping.

## ADR 5 — Cancellation is best-effort at the source boundary

**Decision.** `AbortSignal` races every source read; aborting rejects the consumer's `next()` with `StreamAbortedError`; cleanup closes buffers and returns source iterators. We do not attempt to cancel arbitrary async iterables.

**Why.** Only the source itself can truly cancel I/O. Promising otherwise would be dishonest.

**Trade-off.** A source that ignores `return()` and never settles keeps its own resources. Documented; abortable transports (e.g. `fetch` with signal) are the application's responsibility.

## ADR 6 — Lone UTF-16 surrogates are accepted (JSON.parse compatibility)

**Decision.** The parser keeps unpaired surrogates (from raw characters or `\uD800`-style escapes) instead of rejecting them.

**Why.** `JSON.parse` accepts them; rejecting would make the parser stricter than the platform's canonical parser and break round-trip equivalence (a property test asserts exact equivalence with `JSON.parse`).

**Trade-off.** Slightly more permissive than RFC 8259 strictly requires. Recorded in README limitations.

## ADR 7 — Mid-number truncation repair produces the truncated number

**Decision.** Repairing `[-5` (from `[-5e-324]`) yields `[-5]`, which is _not_ a structural subset of `[-5e-324]`.

**Why.** Closing open containers must terminate an unterminated number to produce valid JSON; the only sound interpretation is the digits received so far.

**Mitigation.** The repair property test excludes cuts between two number-continuation characters (documented mid-number cuts), and this behavior is covered by an explicit test and listed in README limitations.

## ADR 8 — Repairs are reported, never silent

**Decision.** Every repair produces a `repairs` array on the `repaired-final` event; the value is never presented as originally valid.

**Why.** "Never silently modify invalid data and report it as originally valid" — the event type itself (`repaired-final` ≠ `final`) makes repair observable at the consumer.

## ADR 9 — Lazy, revision-cached partial snapshots

**Decision.** `feed()` results carry a _lazy getter_ for `partial`; snapshots are cached per revision.

**Why.** The original eager snapshot made `feed()` O(tree) per call — measured as a 10-minute-plus benchmark hang on a 200 KB payload with 1-char chunks (≈200k feeds). Snapshot-on-demand keeps `feed()` O(chunk) while preserving identical observable behavior.

## ADR 10 — tinybench directly, not `vitest bench`

**Decision.** Benchmarks run through `benchmarks/run.mjs` on tinybench.

**Why.** Vitest 5 removed the public `bench` export (verified empirically against the installed vitest 5.1.2). tinybench is the same benchmark engine, dependency-present, runner-independent, and keeps CI simpler.

## ADR 11 — Zero runtime dependencies; Zod as optional peer

**Decision.** The package has no `dependencies`. Zod is an optional peer (`^3.24.0 || ^4.0.0`).

**Why.** A streaming-infrastructure library sits at the bottom of dependency trees; it must not drag validation frameworks into every consumer. Standard Schema v1 support covers other validators.

## ADR 12 — Errors never carry credentials or raw prompts

**Decision.** Error `context` fields contain indices, offsets, counts, and short structural previews — never API keys, headers, or prompt text.

**Why.** Errors cross logs and telemetry systems routinely; the library never sees credentials in the first place (users pass _already-received_ chunks), and that boundary is kept explicit.

## ADR 13 — `JsonParseStatus` distinguishes incomplete from invalid

**Decision.** `feed()`/`end()` return `incomplete | complete | invalid`; the parser itself never throws for bad input.

**Why.** Streaming demands the three-way classification (wait more / done / never valid); exceptions from `feed()` would force callers into try/catch control flow for routine stream states.

## ADR 14 — `package-lock.json` is intentionally not committed

**Decision.** The repository carries no lockfile. CI installs dependencies with `npm install`, and local development keeps a private lockfile that is never published.

**Why.** This is a library package: consumers resolve their own dependency tree from the published manifest, so a committed lockfile would pin transitive versions for every downstream user without protecting them from anything. The zero-runtime-dependency policy (ADR 11) keeps the install graph tiny, and the CI workflow therefore installs with `npm install` instead of `npm ci`.

**Trade-offs.** CI gives up the strict `npm ci` reproduction guarantee (which requires a lockfile) and resolves ranges on every run; contributors who need reproducible installs generate their own lockfile locally.
