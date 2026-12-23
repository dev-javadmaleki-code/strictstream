import type {
  NormalizedDelta,
  RepairFixer,
  RepairPipeline,
  RepairReport,
  StrictStreamEvent,
  StrictStreamOptions,
  StreamSelection,
  ToolCallSelector,
} from '../types.js'
import { IncrementalJsonParser } from './json-parser.js'
import {
  JsonParseError,
  RepairFailedError,
  StreamAbortedError,
  StreamLimitError,
  ValidationFailedError,
} from './errors.js'
import { resolveValidator, type PartialValidator } from './validation.js'
import { StreamBuffer } from './backpressure.js'
import { repairPipeline } from '../repair/index.js'

interface ToolCallInfo {
  index: number
  id?: string
  name?: string
}

/**
 * Creates a strict stream: an async iterable that turns a normalized delta
 * stream into validated, typed partial objects.
 *
 * The default iteration mode is *lazy pull-based*: fragments are pulled from
 * the source only when the consumer asks for the next event, giving natural
 * backpressure with zero buffering. Passing `buffer` switches to eager
 * buffering through a bounded queue (see `StreamBuffer`).
 *
 * Partial events expose only values that are fully parsed; partial validation
 * runs when the schema supports it. The final value is always fully validated
 * before the `final` (or `repaired-final`) event is emitted.
 */
export function createStrictStream<T = unknown>(
  options: StrictStreamOptions
): AsyncIterable<StrictStreamEvent<T>> {
  const {
    adapter,
    select = 'text',
    schema,
    buffer,
    limits,
    signal,
    repair,
    emitPartials = true,
  } = options
  const validator = resolveValidator<T>(schema)

  // `T` is erased at runtime and only refines the consumer-side event type.
  return runStream({
    adapter,
    select,
    validator,
    buffer,
    limits,
    signal,
    repair,
    emitPartials,
  }) as AsyncIterable<StrictStreamEvent<T>>
}

interface RunConfig {
  adapter: AsyncIterable<NormalizedDelta>
  select: StreamSelection
  validator: PartialValidator<unknown> | null
  buffer?: StrictStreamOptions['buffer']
  limits?: StrictStreamOptions['limits']
  signal?: AbortSignal
  repair?: RepairFixer[] | RepairPipeline
  emitPartials: boolean
}

async function* runStream(config: RunConfig): AsyncGenerator<StrictStreamEvent<unknown>> {
  const { adapter, select, validator, buffer, limits, signal, repair, emitPartials } = config
  const parser = new IncrementalJsonParser()
  let raw = ''
  let lastRevision = 0
  const toolCalls: ToolCallInfo[] = []
  let activeToolIndex: number | null = null

  const appendFragment = (fragment: string): void => {
    raw += fragment
    if (limits !== undefined && raw.length > limits.maxBytes) {
      throw new StreamLimitError(
        `stream exceeded the configured maximum of ${limits.maxBytes} characters`,
        { received: raw.length, maxBytes: limits.maxBytes }
      )
    }
    const result = parser.feed(fragment)
    if (result.status === 'invalid') {
      throw new JsonParseError(result.error ?? 'invalid JSON', {
        offset: result.errorOffset,
        charsFed: parser.charsFed,
      })
    }
  }

  const buildPartialEvent = (): StrictStreamEvent<unknown> | null => {
    if (!emitPartials || parser.revision <= lastRevision) return null
    // A partial that equals the complete root would only duplicate the
    // upcoming `final` event — skip it.
    if (parser.isRootDone) return null
    lastRevision = parser.revision
    const partialValue = parser.partial
    if (partialValue === undefined) return null
    return {
      type: 'partial',
      value: partialValue,
      validation: validator === null ? null : validator.validatePartial(partialValue),
    }
  }

  const iterator = createDeltaIterator(adapter, buffer, signal)
  try {
    while (true) {
      const next = await raceWithAbort(iterator.next(), signal)
      if (next.done) break
      const delta = next.value
      if (delta.type === 'text-delta') {
        if (select === 'text') {
          appendFragment(delta.text)
          const event = buildPartialEvent()
          if (event !== null) yield event
        }
      } else if (delta.type === 'tool-call-start') {
        const info: ToolCallInfo = { index: delta.index }
        if (delta.id !== undefined) info.id = delta.id
        if (delta.name !== undefined) info.name = delta.name
        toolCalls.push(info)
        if (select !== 'text' && activeToolIndex === null && matchesSelection(select, info)) {
          activeToolIndex = delta.index
        }
      } else if (delta.type === 'tool-call-delta') {
        if (select !== 'text' && activeToolIndex !== null && delta.index === activeToolIndex) {
          appendFragment(delta.fragment)
          const event = buildPartialEvent()
          if (event !== null) yield event
        }
      }
    }
  } finally {
    await iterator.return?.()
  }

  if (signal?.aborted) throw new StreamAbortedError()

  const final = parser.end()
  if (final.status === 'invalid') {
    throw new JsonParseError(final.error ?? 'invalid JSON', {
      offset: final.errorOffset,
      charsFed: parser.charsFed,
    })
  }
  if (final.status === 'complete') {
    yield finalizeEvent(parser.partial, validator, [])
    return
  }

  // Incomplete stream → explicit, bounded repair attempt.
  const pipeline = Array.isArray(repair) ? repairPipeline(repair) : repair
  if (pipeline === undefined) {
    throw new JsonParseError(
      `stream ended with incomplete JSON after ${parser.charsFed} characters (no repair pipeline configured)`,
      { charsFed: parser.charsFed, received: raw.length }
    )
  }
  const attempt = pipeline.apply(raw)
  if (attempt === null) {
    throw new RepairFailedError(
      'stream ended with incomplete JSON and the repair pipeline could not produce a complete value',
      { charsFed: parser.charsFed }
    )
  }
  const reparsed = new IncrementalJsonParser()
  const fed = reparsed.feed(attempt.text)
  if (fed.status !== 'invalid' && reparsed.end().status === 'complete') {
    yield finalizeEvent(reparsed.partial, validator, attempt.repairs)
    return
  }
  throw new RepairFailedError('repair pipeline output is not a complete JSON value', {
    repairs: attempt.repairs.map((r) => r.fixer),
  })
}

function finalizeEvent(
  value: unknown,
  validator: PartialValidator<unknown> | null,
  repairs: RepairReport[]
): StrictStreamEvent<unknown> {
  if (validator === null) {
    if (repairs.length === 0) return { type: 'final', value }
    return { type: 'repaired-final', value, repairs }
  }
  const result = validator.validateFinal(value)
  if (!result.ok) {
    throw new ValidationFailedError('final value failed schema validation', result.issues, {
      issueCount: result.issues.length,
    })
  }
  const validated = result.value ?? value
  if (repairs.length === 0) return { type: 'final', value: validated }
  return { type: 'repaired-final', value: validated, repairs }
}

function matchesSelection(select: StreamSelection, info: ToolCallInfo): boolean {
  const selector = (select as { toolCall: ToolCallSelector }).toolCall
  if (selector === 'first') return true
  if (typeof selector === 'number') return selector === info.index
  return selector(info)
}

interface DeltaIterator {
  next(): Promise<IteratorResult<NormalizedDelta>>
  return?: () => Promise<void>
}

function createDeltaIterator(
  adapter: AsyncIterable<NormalizedDelta>,
  buffer: StrictStreamOptions['buffer'],
  signal: AbortSignal | undefined
): DeltaIterator {
  if (buffer === undefined) {
    // Lazy mode: pull one delta at a time directly from the source.
    const inner = adapter[Symbol.asyncIterator]()
    return {
      next: () => raceWithAbort(inner.next(), signal),
      return: async () => {
        await inner.return?.()
      },
    }
  }
  // Buffered mode: an eager pump fills a bounded queue; the consumer drains it.
  const streamBuffer = new StreamBuffer<NormalizedDelta>(buffer.capacity, buffer.overflow)
  void streamBuffer.pump(adapter)
  return {
    next: () => raceWithAbort(streamBuffer.next(), signal),
    return: async () => {
      streamBuffer.close()
    },
  }
}

/**
 * Races a promise against an abort signal so that a stalled source cannot
 * block cancellation. Non-abort rejections propagate unchanged.
 */
function raceWithAbort<U>(promise: Promise<U>, signal: AbortSignal | undefined): Promise<U> {
  if (signal === undefined) return promise
  if (signal.aborted) {
    // The underlying promise may still settle later; keep it handled so the
    // process never reports an unhandled rejection we intentionally raced away.
    promise.catch(() => {})
    return Promise.reject(new StreamAbortedError())
  }
  return new Promise<U>((resolve, reject) => {
    const onAbort = () => reject(new StreamAbortedError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}
