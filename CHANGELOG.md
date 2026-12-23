# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] — 2026-12-23

Initial release.

### Added

- Incremental, stateful JSON parser with partial value trees and explicit
  `incomplete` / `complete` / `invalid` classification (`IncrementalJsonParser`).
- WHATWG-conformant SSE parser with streaming UTF-8 decoding (`SseParser`,
  `Utf8ChunkDecoder`, `sseMessages`, `sseData`).
- Provider adapters: OpenAI (chat streaming incl. fragmented tool-call
  arguments), Anthropic (`input_json_delta`), Gemini (SSE chunks), and a generic
  delta source.
- `createStrictStream` pipeline: text/tool-call selection, partial + final
  events, Zod (deep partial walking) and Standard Schema v1 validation,
  bounded repair pipelines, `AbortSignal` cancellation, `maxBytes` limits.
- Bounded queue with `block` / `fail` backpressure policies (`StreamBuffer`).
- Typed error taxonomy with stable codes.
- 202 offline tests (unit, integration, property-based, contracts) with
  enforced coverage thresholds; tinybench benchmark suite and memory profile.
- Documentation: architecture (Mermaid), ADRs, research notes, testing and
  benchmark methodology, security notes.
