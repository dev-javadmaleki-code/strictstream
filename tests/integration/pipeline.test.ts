import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createStrictStream,
  defaultRepairPipeline,
  genericAdapter,
  openaiAdapter,
  type NormalizedDelta,
  type StrictStreamEvent,
} from '../../src/index.js'
import {
  BackpressureError,
  JsonParseError,
  RepairFailedError,
  StreamAbortedError,
  StreamLimitError,
  UnsupportedSchemaError,
  ValidationFailedError,
} from '../../src/core/errors.js'
import { asyncOf, chunkString, openaiToolCallChunks, WEATHER_ARGS } from '../fixtures/synthetic.js'

const weatherSchema = z.object({
  location: z.string(),
  unit: z.string(),
})

async function events(
  stream: AsyncIterable<StrictStreamEvent<unknown>>
): Promise<StrictStreamEvent<unknown>[]> {
  const out: StrictStreamEvent<unknown>[] = []
  for await (const event of stream) out.push(event)
  return out
}

function textSource(text: string, sizes: readonly number[] = [1]): AsyncIterable<NormalizedDelta> {
  return genericAdapter(
    asyncOf(chunkString(text, sizes).map((t) => ({ type: 'text', text: t }) as const))
  )
}

describe('createStrictStream — text selection', () => {
  it('emits partial events and a validated final event', async () => {
    const stream = createStrictStream({
      adapter: textSource('{"location":"San Francisco","unit":"celsius"}', [18, 10, 5]),
      schema: weatherSchema,
    })
    const out = await events(stream)
    const partials = out.filter((e) => e.type === 'partial')
    expect(partials.length).toBeGreaterThan(0)
    expect(partials[0]).toMatchObject({ type: 'partial', value: { location: 'San Francisco' } })
    expect(partials.every((p) => p.type === 'partial' && p.validation?.valid === true)).toBe(true)
    expect(out[out.length - 1]).toEqual({
      type: 'final',
      value: { location: 'San Francisco', unit: 'celsius' },
    })
  })

  it('reports partial validation issues and fails the final event', async () => {
    const schema = z.object({ a: z.string(), b: z.number() })
    // 'a' is a number once it completes → invalid partial issue, stream continues.
    const stream = createStrictStream({ adapter: textSource('{"a":123,"b":"x"}'), schema })
    const partials: StrictStreamEvent<unknown>[] = []
    await expect(async () => {
      for await (const event of stream) partials.push(event)
    }).rejects.toThrow(ValidationFailedError)

    const partial = partials.find(
      (e) =>
        e.type === 'partial' && typeof e.value === 'object' && e.value !== null && 'a' in e.value
    )
    expect(partial?.type).toBe('partial')
    if (partial?.type === 'partial') {
      expect(partial.validation?.valid).toBe(false)
      expect(partial.validation?.issues[0]?.path).toEqual(['a'])
    }
    // The final value violates the schema (a: number vs string) → typed error.
    await expect(
      events(createStrictStream({ adapter: textSource('{"a":1}'), schema }))
    ).rejects.toThrow(ValidationFailedError)
  })

  it('works without a schema (passthrough)', async () => {
    const out = await events(createStrictStream({ adapter: textSource('[1,2,3]') }))
    expect(out[out.length - 1]).toEqual({ type: 'final', value: [1, 2, 3] })
  })

  it('can disable partial events', async () => {
    const out = await events(
      createStrictStream({
        adapter: textSource('{"a":1}'),
        schema: z.object({ a: z.number() }),
        emitPartials: false,
      })
    )
    expect(out).toEqual([{ type: 'final', value: { a: 1 } }])
  })

  it('throws JsonParseError for invalid streams', async () => {
    await expect(events(createStrictStream({ adapter: textSource('not json') }))).rejects.toThrow(
      JsonParseError
    )
  })

  it('throws JsonParseError for incomplete streams without repair', async () => {
    const error = await events(createStrictStream({ adapter: textSource('{"a":1') })).catch(
      (e) => e
    )
    expect(error).toBeInstanceOf(JsonParseError)
    expect(error.message).toContain('incomplete')
  })

  it('throws JsonParseError when the selected channel stays empty', async () => {
    const fragments = chunkString(WEATHER_ARGS, [9])
    const out = await events(
      createStrictStream({ adapter: openaiAdapter(asyncOf(openaiToolCallChunks(fragments))) })
    ).catch((e) => e)
    // Text selection with only tool calls present → empty text → parse error.
    expect(out).toBeInstanceOf(JsonParseError)
  })

  it('throws UnsupportedSchemaError for invalid schemas', () => {
    expect(() => createStrictStream({ adapter: textSource('{}'), schema: 42 })).toThrow(
      UnsupportedSchemaError
    )
  })

  it('enforces maxBytes limits', async () => {
    await expect(
      events(
        createStrictStream({ adapter: textSource('{"a":123456}', [3]), limits: { maxBytes: 5 } })
      )
    ).rejects.toThrow(StreamLimitError)
  })
})

describe('createStrictStream — tool-call selection', () => {
  const args = WEATHER_ARGS

  function twoToolCalls(): AsyncIterable<NormalizedDelta> {
    const fragmentsA = chunkString('{"x":1}', [2])
    const fragmentsB = chunkString(args, [7, 4])
    const chunks: unknown[] = []
    for (const f of fragmentsA) {
      chunks.push({
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: f } }] } }],
      })
    }
    chunks.push({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 1, id: 'call_2', type: 'function', function: { name: 'other' } }],
          },
        },
      ],
    })
    for (const f of fragmentsB) {
      chunks.push({
        choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: f } }] } }],
      })
    }
    return openaiAdapter(asyncOf(chunks))
  }

  it('selects by index', async () => {
    const out = await events(
      createStrictStream({
        adapter: twoToolCalls(),
        select: { toolCall: 1 },
        schema: weatherSchema,
      })
    )
    expect(out[out.length - 1]).toEqual({
      type: 'final',
      value: { location: 'San Francisco', unit: 'celsius' },
    })
  })

  it('selects the first tool call', async () => {
    const out = await events(
      createStrictStream({ adapter: twoToolCalls(), select: { toolCall: 'first' } })
    )
    expect(out[out.length - 1]).toEqual({ type: 'final', value: { x: 1 } })
  })

  it('selects with a predicate', async () => {
    const out = await events(
      createStrictStream({
        adapter: twoToolCalls(),
        select: { toolCall: (call) => call.name === 'other' },
      })
    )
    expect(out[out.length - 1]).toEqual({
      type: 'final',
      value: { location: 'San Francisco', unit: 'celsius' },
    })
  })

  it('parses openai tool-call fragments end to end', async () => {
    const fragments = chunkString(args, [5, 3, 14])
    const out = await events(
      createStrictStream({
        adapter: openaiAdapter(asyncOf(openaiToolCallChunks(fragments))),
        select: { toolCall: 0 },
      })
    )
    expect(out[out.length - 1]).toEqual({
      type: 'final',
      value: { location: 'San Francisco', unit: 'celsius' },
    })
  })
})

describe('createStrictStream — repair', () => {
  it('repairs truncated streams when a repair pipeline is configured', async () => {
    const source = textSource('{"location":"San Francisco","unit":"cel')
    const out = await events(
      createStrictStream({ adapter: source, repair: defaultRepairPipeline, schema: weatherSchema })
    )
    expect(out[out.length - 1]).toEqual({
      type: 'repaired-final',
      value: { location: 'San Francisco', unit: 'cel' },
      repairs: expect.arrayContaining([
        expect.objectContaining({ fixer: 'close-open-containers' }),
      ]),
    })
  })

  it('throws RepairFailedError when repair cannot produce a value', async () => {
    await expect(
      events(createStrictStream({ adapter: textSource('{"a":'), repair: defaultRepairPipeline }))
    ).rejects.toThrow(RepairFailedError)
  })

  it('throws RepairFailedError when repaired output is invalid', async () => {
    const badRepair = {
      apply: () => ({ text: '{broken', repairs: [] as never[] }),
    }
    await expect(
      events(
        createStrictStream({
          adapter: textSource('{"a":'),
          repair: badRepair as never,
        })
      )
    ).rejects.toThrow(RepairFailedError)
  })
})

describe('createStrictStream — backpressure modes', () => {
  it('buffered mode produces identical results with capacity 1', async () => {
    const out = await events(
      createStrictStream({
        adapter: textSource('{"a":1,"b":[2,3]}', [2, 1, 4]),
        buffer: { capacity: 1, overflow: 'block' },
      })
    )
    expect(out[out.length - 1]).toEqual({ type: 'final', value: { a: 1, b: [2, 3] } })
  })

  it('buffered mode with overflow: fail surfaces BackpressureError', async () => {
    // The eager pump overflows capacity 1 while the external consumer is
    // paused on an early partial event.
    const schema = z.object({ a: z.number(), b: z.number() })
    const error = await (async () => {
      for await (const _event of createStrictStream({
        adapter: textSource('{"a":1,"bbbbbbbbbbbbbbbbbbbb":2}'),
        schema,
        buffer: { capacity: 1, overflow: 'fail' },
      })) {
        await new Promise((resolve) => setTimeout(resolve, 5)) // slow consumer
      }
    })().catch((e) => e)
    expect(error).toBeInstanceOf(BackpressureError)
  })
})

describe('createStrictStream — cancellation', () => {
  it('rejects with StreamAbortedError when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      events(createStrictStream({ adapter: textSource('{"a":1}'), signal: controller.signal }))
    ).rejects.toThrow(StreamAbortedError)
  })

  it('rejects with StreamAbortedError when aborted mid-stream', async () => {
    const controller = new AbortController()
    let fed = 0
    async function* slowSource(): AsyncGenerator<{ type: 'text'; text: string }> {
      for (const chunk of chunkString('{"a":1}', [3])) {
        fed++
        if (fed === 2) controller.abort()
        yield { type: 'text', text: chunk }
      }
    }
    await expect(
      events(
        createStrictStream({ adapter: genericAdapter(slowSource()), signal: controller.signal })
      )
    ).rejects.toThrow(StreamAbortedError)
  })

  it('runs source cleanup when the consumer breaks out', async () => {
    let cleaned = false
    async function* source(): AsyncGenerator<{ type: 'text'; text: string }> {
      try {
        yield { type: 'text', text: '{"a":' }
        yield { type: 'text', text: '1,' } // first partial event lands here
        yield { type: 'text', text: '"b":2}' }
      } finally {
        cleaned = true
      }
    }
    const stream = createStrictStream({ adapter: genericAdapter(source()) })
    for await (const _event of stream) break
    // Allow the generator finalizer to run.
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(cleaned).toBe(true)
  })
})
