import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import * as strictstream from '../../src/index.js'
import {
  createStrictStream,
  genericAdapter,
  type NormalizedDelta,
  type StrictStreamEvent,
} from '../../src/index.js'

describe('public API surface', () => {
  it('exports the documented functions and classes', () => {
    expect(typeof strictstream.createStrictStream).toBe('function')
    expect(typeof strictstream.openaiAdapter).toBe('function')
    expect(typeof strictstream.anthropicAdapter).toBe('function')
    expect(typeof strictstream.geminiAdapter).toBe('function')
    expect(typeof strictstream.genericAdapter).toBe('function')
    expect(typeof strictstream.SseParser).toBe('function')
    expect(typeof strictstream.IncrementalJsonParser).toBe('function')
    expect(typeof strictstream.StreamBuffer).toBe('function')
    expect(typeof strictstream.parseJsonIncrementally).toBe('function')
    expect(typeof strictstream.repairPipeline).toBe('function')
    expect(typeof strictstream.defaultRepairPipeline.apply).toBe('function')
    expect(typeof strictstream.closeUnterminatedStrings.apply).toBe('function')
    expect(typeof strictstream.removeTrailingComma.apply).toBe('function')
    expect(typeof strictstream.closeOpenContainers.apply).toBe('function')
    expect(typeof strictstream.sseMessages).toBe('function')
    expect(typeof strictstream.sseData).toBe('function')
    expect(typeof strictstream.decodeUtf8Chunks).toBe('function')
  })

  it('exports the documented error classes with stable codes', () => {
    const cases: Array<[strictstream.StrictStreamError, string]> = [
      [new strictstream.ProviderProtocolError('x'), 'PROVIDER_PROTOCOL'],
      [new strictstream.JsonParseError('x'), 'JSON_PARSE'],
      [new strictstream.ValidationFailedError('x', []), 'VALIDATION_FAILED'],
      [new strictstream.StreamAbortedError(), 'STREAM_ABORTED'],
      [new strictstream.BackpressureError('x'), 'BACKPRESSURE'],
      [new strictstream.StreamLimitError('x'), 'STREAM_LIMIT'],
      [new strictstream.RepairFailedError('x'), 'REPAIR_FAILED'],
      [new strictstream.UnsupportedSchemaError('x'), 'UNSUPPORTED_SCHEMA'],
    ]
    for (const [error, code] of cases) {
      expect(error).toBeInstanceOf(strictstream.StrictStreamError)
      expect(error.code).toBe(code)
      expect(error.name).toBeTruthy()
      expect(error.message.length).toBeGreaterThan(0)
    }
  })

  it('createStrictStream returns an AsyncIterable', () => {
    async function* empty(): AsyncGenerator<{ type: 'text'; text: string }> {}
    const stream = createStrictStream({ adapter: genericAdapter(empty()) })
    expect(typeof stream[Symbol.asyncIterator]).toBe('function')
  })

  it('NormalizedDelta forms a discriminated union with the documented fields', () => {
    const text: NormalizedDelta = { type: 'text-delta', text: 'a' }
    const start: NormalizedDelta = { type: 'tool-call-start', index: 0, id: 'x', name: 'y' }
    const delta: NormalizedDelta = { type: 'tool-call-delta', index: 0, fragment: '{}' }
    for (const event of [text, start, delta]) {
      expect(typeof event.type).toBe('string')
    }
  })
})

describe('README quickstart contract', () => {
  it('streams a Zod-validated object from a generic source', async () => {
    const schema = z.object({ location: z.string(), temperature: z.number() })

    async function* source(): AsyncGenerator<{ type: 'text'; text: string }> {
      yield { type: 'text', text: '{"location":"Paris"' }
      yield { type: 'text', text: ',"temperature":21}' }
    }

    const stream = createStrictStream({ adapter: genericAdapter(source()), schema })

    const seen: StrictStreamEvent<unknown>[] = []
    for await (const event of stream) seen.push(event)

    expect(seen).toEqual([
      {
        type: 'partial',
        value: { location: 'Paris' },
        validation: { valid: true, issues: [] },
      },
      { type: 'final', value: { location: 'Paris', temperature: 21 } },
    ])
  })
})
