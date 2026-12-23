/**
 * Normalized streaming events produced by provider adapters.
 *
 * Adapters translate provider-specific streaming protocols into these events
 * so the downstream pipeline is provider-neutral.
 */
export type NormalizedDelta = TextDeltaEvent | ToolCallStartEvent | ToolCallDeltaEvent

/** A fragment of assistant text. */
export interface TextDeltaEvent {
  type: 'text-delta'
  text: string
}

/** The start of a tool call. `id` and `name` may arrive only on the first fragment. */
export interface ToolCallStartEvent {
  type: 'tool-call-start'
  index: number
  id?: string
  name?: string
}

/** A fragment of tool-call argument JSON. */
export interface ToolCallDeltaEvent {
  type: 'tool-call-delta'
  index: number
  fragment: string
}

/**
 * Standard Schema v1 (see https://standardschema.dev).
 * Vendored interface definition as recommended by the specification.
 */
export type StandardSchemaV1<Input = unknown, Output = Input> = {
  readonly '~standard': StandardSchemaV1.Props<Input, Output>
}

// eslint-disable-next-line @typescript-eslint/no-namespace -- vendored Standard Schema v1 spec shape (https://standardschema.dev)
export declare namespace StandardSchemaV1 {
  interface Props<Input = unknown, Output = Input> {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: unknown
    ) => StandardSchemaV1.Result<Output> | Promise<StandardSchemaV1.Result<Output>>
  }

  type Result<Output> =
    | { readonly value: Output; readonly issues?: undefined | readonly Issue[] }
    | { readonly value?: undefined; readonly issues: readonly Issue[] }

  interface Issue {
    readonly message: string
    readonly path?: ReadonlyArray<PropertyKey> | undefined
  }
}

/** A structured validation issue, converted to plain data so it never carries exceptions. */
export interface ValidationIssue {
  path: Array<string | number>
  message: string
}

/** The outcome of validating a partial value. */
export interface PartialValidation {
  valid: boolean
  issues: ValidationIssue[]
}

/** Events emitted by {@link createStrictStream}. */
export type StrictStreamEvent<T> =
  | { type: 'partial'; value: unknown; validation: PartialValidation | null }
  | { type: 'final'; value: T }
  | { type: 'repaired-final'; value: T; repairs: RepairReport[] }

/**
 * `validation` is `null` when no schema was provided or the schema does not
 * support partial validation (e.g. a plain Standard Schema validator).
 * Partial events are intermediate observations, never final validation results.
 */
export type PartialStreamEvent = Extract<StrictStreamEvent<unknown>, { type: 'partial' }>

/** Report of a single repair action applied by a fixer. */
export interface RepairReport {
  fixer: string
  action: string
}

/**
 * A deterministic, local JSON repair fixer.
 * Fixers never perform network I/O; they only transform buffered text.
 */
export interface RepairFixer {
  id: string
  description: string
  apply(buffer: string): { text: string; action: string } | null
}

/** A bounded composition of repair fixers. */
export interface RepairPipeline {
  apply(buffer: string): { text: string; repairs: RepairReport[] } | null
}

/** How the pipeline selects which JSON payload to parse. Defaults to `'text'`. */
export type StreamSelection = 'text' | { toolCall: ToolCallSelector }

export type ToolCallSelector =
  number | 'first' | ((call: { index: number; id?: string; name?: string }) => boolean)

export interface StreamBufferOptions {
  /** Maximum number of deltas buffered between the source and the consumer. */
  capacity: number
  /**
   * What happens when the buffer is full:
   * - `block` — the producer waits for the consumer (recommended default).
   * - `fail` — a `BackpressureError` is thrown.
   *
   * A `drop` policy is intentionally not offered: dropping fragments of a
   * structured stream silently corrupts the parsed JSON.
   */
  overflow: 'block' | 'fail'
}

export interface StreamLimits {
  /** Maximum number of accumulated characters; exceeding it throws `StreamLimitError`. */
  maxBytes: number
}

export interface StrictStreamOptions {
  /** The normalized delta stream produced by a provider adapter. */
  adapter: AsyncIterable<NormalizedDelta>
  /** Which payload to parse: the text channel or a tool-call argument stream. */
  select?: StreamSelection
  /** A Zod schema (v3.24+ / v4) or any Standard Schema v1 schema. Optional. */
  schema?: unknown
  /** Enable eager buffering with a bounded queue. Default: lazy pull-based iteration. */
  buffer?: StreamBufferOptions
  /** Resource limits guarding against unbounded streams. */
  limits?: StreamLimits
  /** Aborts the stream; pending iterations reject with `StreamAbortedError`. */
  signal?: AbortSignal
  /** Repair fixers (or a pre-built pipeline) applied when the stream ends incomplete. */
  repair?: RepairFixer[] | RepairPipeline
  /** Emit `partial` events. Default: true. */
  emitPartials?: boolean
}

/** A parsed Server-Sent Events message. */
export interface SseMessage {
  event?: string
  data: string
  id?: string
  retry?: number
}

/** Status of the incremental JSON parser at any point in time. */
export type JsonParseStatus =
  /** More input is required; the value so far may still become valid. */
  | 'incomplete'
  /** A complete JSON value was received (only after `end()`). */
  | 'complete'
  /** The received characters can never form a valid JSON value. */
  | 'invalid'
