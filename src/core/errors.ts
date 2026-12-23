/**
 * Explicit error taxonomy. Every failure carries a stable machine-readable
 * `code` plus structured `context` metadata. Errors never contain API keys,
 * authorization headers, or raw prompt content.
 */

export type StrictStreamErrorCode =
  | 'PROVIDER_PROTOCOL'
  | 'JSON_PARSE'
  | 'VALIDATION_FAILED'
  | 'STREAM_ABORTED'
  | 'BACKPRESSURE'
  | 'STREAM_LIMIT'
  | 'REPAIR_FAILED'
  | 'UNSUPPORTED_SCHEMA'

export class StrictStreamError extends Error {
  readonly code: StrictStreamErrorCode
  readonly context: Record<string, unknown>

  constructor(code: StrictStreamErrorCode, message: string, context: Record<string, unknown> = {}) {
    super(message)
    this.name = 'StrictStreamError'
    this.code = code
    this.context = context
  }
}

/** The provider stream violated its expected protocol shape. */
export class ProviderProtocolError extends StrictStreamError {
  constructor(message: string, context: Record<string, unknown> = {}) {
    super('PROVIDER_PROTOCOL', message, context)
    this.name = 'ProviderProtocolError'
  }
}

/** The accumulated characters cannot form a valid JSON value. */
export class JsonParseError extends StrictStreamError {
  constructor(message: string, context: Record<string, unknown> = {}) {
    super('JSON_PARSE', message, context)
    this.name = 'JsonParseError'
  }
}

/** The final value did not satisfy the provided schema. */
export class ValidationFailedError extends StrictStreamError {
  readonly issues: ReadonlyArray<{ path: Array<string | number>; message: string }>

  constructor(
    message: string,
    issues: ReadonlyArray<{ path: Array<string | number>; message: string }>,
    context: Record<string, unknown> = {}
  ) {
    super('VALIDATION_FAILED', message, { ...context, issues })
    this.name = 'ValidationFailedError'
    this.issues = issues
  }
}

/** The stream was aborted through its `AbortSignal`. */
export class StreamAbortedError extends StrictStreamError {
  constructor(context: Record<string, unknown> = {}) {
    super('STREAM_ABORTED', 'stream was aborted', context)
    this.name = 'StreamAbortedError'
  }
}

/** The bounded buffer overflowed while configured with `overflow: 'fail'`. */
export class BackpressureError extends StrictStreamError {
  constructor(message: string, context: Record<string, unknown> = {}) {
    super('BACKPRESSURE', message, context)
    this.name = 'BackpressureError'
  }
}

/** A configured resource limit (e.g. `limits.maxBytes`) was exceeded. */
export class StreamLimitError extends StrictStreamError {
  constructor(message: string, context: Record<string, unknown> = {}) {
    super('STREAM_LIMIT', message, context)
    this.name = 'StreamLimitError'
  }
}

/** The repair pipeline could not turn an incomplete stream into a complete value. */
export class RepairFailedError extends StrictStreamError {
  constructor(message: string, context: Record<string, unknown> = {}) {
    super('REPAIR_FAILED', message, context)
    this.name = 'RepairFailedError'
  }
}

/** A schema was supplied that is neither Zod nor a Standard Schema v1 schema. */
export class UnsupportedSchemaError extends StrictStreamError {
  constructor(message: string, context: Record<string, unknown> = {}) {
    super('UNSUPPORTED_SCHEMA', message, context)
    this.name = 'UnsupportedSchemaError'
  }
}
