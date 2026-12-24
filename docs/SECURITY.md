# Security Notes

## Threat model

`strictstream` processes **untrusted, provider-generated stream content** (text deltas, tool-call argument fragments) and returns parsed objects. The application supplies all sources; the library performs **no network I/O** and reads no environment variables or files.

## Security posture

### What the library guarantees

1. **Bounded memory against hostile streams.** `limits.maxBytes` caps the accumulated buffer per stream; exceeding it raises `StreamLimitError` before allocation grows. Without limits, memory grows linearly with stream size — applications integrating untrusted sources should always set `maxBytes`.
2. **Bounded stack against hostile structure.** The parser enforces a container-nesting cap (`maxDepth`, default 512) and rejects deeper input as invalid, preventing stack exhaustion from inputs like `[[[[…`.
3. **No credential exposure.** Errors carry indices, offsets, counts, and short structural previews only — never API keys, headers, or prompt contents. The library never sees credentials by construction.
4. **Deterministic, local repair.** Repair fixers perform no I/O, run at most two bounded passes, are limited to closing already-opened structures/strings and removing trailing commas, and are always reported in the `repaired-final` event. They cannot invent content beyond what the stream contained.
5. **Protocol validation at the boundary.** Adapters raise `ProviderProtocolError` (with chunk context) on malformed shapes instead of guessing; malformed JSON data lines fail with a short preview (≤80 chars).
6. **No silent data loss.** The bounded queue has no `drop` policy; overflow is either blocked or raised (ADR 2).

### What the library does NOT claim

1. **It is not a sandbox.** Parsed output is application data; executing it (e.g. tool calls) is entirely the consumer's responsibility.
2. **Prompt-injection defense is out of scope.** A malicious model can produce _schema-valid_ but semantically malicious content (e.g. valid tool arguments that exfiltrate data when executed). Schema validation is not authorization.
3. **Repair is not sanitization.** A repaired value is still attacker-influenced input; `repaired-final` events should be treated with at least the suspicion of any partial data.
4. **Cancellation is best-effort at the source boundary** (ADR 5). Abortable transports are the application's responsibility.
5. **JSON schema validation does not make content safe to render.** Strings from a validated object may still contain markup/HTML that is unsafe in the consuming context (XSS is a consumer concern).

## Dependency posture

- **Zero runtime dependencies** — the entire supply-chain surface is dev-time only (TypeScript, Vitest, ESLint, Prettier, tsup, fast-check, zod for tests).
- `zod` is an optional peer dependency; Standard Schema v1 consumers need no validation library.
- No network access, no filesystem access, no `process.env` reads, no dynamic `eval`/`new Function`.

## Secure integration checklist

- Set `limits.maxBytes` to a realistic bound for your schemas.
- Pass `AbortSignal` and wire it to your HTTP request's signal.
- Treat `partial` events as unvalidated display data; only `final` events are schema-validated — and even those are model output, not trusted input.
- If executing tool calls derived from `repaired-final` events, apply your own authorization layer (see the related `toolgate` portfolio project for a governance runtime).

## Reporting

Please report security issues via the repository's issue tracker with a minimal reproducer. Do not open public advisories before a fix is released.
