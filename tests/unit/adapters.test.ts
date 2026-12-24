import { describe, expect, it } from 'vitest'
import { openaiAdapter } from '../../src/adapters/openai.js'
import { anthropicAdapter } from '../../src/adapters/anthropic.js'
import { geminiAdapter } from '../../src/adapters/gemini.js'
import { genericAdapter } from '../../src/adapters/generic.js'
import { ProviderProtocolError } from '../../src/core/errors.js'
import type { NormalizedDelta } from '../../src/types.js'
import {
  anthropicToolUseEvents,
  asyncOf,
  chunkString,
  geminiFunctionCallChunk,
  geminiTextChunks,
  openaiSseToolCallDataLines,
  openaiTextChunks,
  openaiToolCallChunks,
  WEATHER_ARGS,
} from '../fixtures/synthetic.js'

async function collect(source: AsyncIterable<NormalizedDelta>): Promise<NormalizedDelta[]> {
  const out: NormalizedDelta[] = []
  for await (const delta of source) out.push(delta)
  return out
}

describe('openaiAdapter', () => {
  it('normalizes text content deltas', async () => {
    const events = await collect(openaiAdapter(asyncOf(openaiTextChunks)))
    expect(events).toEqual([
      { type: 'text-delta', text: '{"loc' },
      { type: 'text-delta', text: 'ation":"Paris"}' },
    ])
  })

  it('normalizes fragmented tool-call arguments', async () => {
    const fragments = chunkString(WEATHER_ARGS, [7, 3, 11, 2, 99])
    const events = await collect(openaiAdapter(asyncOf(openaiToolCallChunks(fragments))))
    expect(events[0]).toEqual({
      type: 'tool-call-start',
      index: 0,
      id: 'call_1',
      name: 'get_weather',
    })
    const argumentFragments = events
      .filter(
        (e): e is Extract<NormalizedDelta, { type: 'tool-call-delta' }> =>
          e.type === 'tool-call-delta'
      )
      .map((e) => e.fragment)
      .join('')
    expect(argumentFragments).toBe(WEATHER_ARGS)
  })

  it('accepts raw SSE data-line strings including [DONE]', async () => {
    const fragments = chunkString(WEATHER_ARGS, [5, 9])
    const events = await collect(openaiAdapter(asyncOf(openaiSseToolCallDataLines(fragments))))
    expect(events.some((e) => e.type === 'tool-call-delta')).toBe(true)
    expect(events.some((e) => e.type === 'tool-call-start')).toBe(true)
  })

  it('synthesizes a tool-call start when arguments arrive without id/name first', async () => {
    const chunks = [
      {
        choices: [
          { index: 0, delta: { tool_calls: [{ index: 2, function: { arguments: '{"a"' } }] } },
        ],
      },
    ]
    const events = await collect(openaiAdapter(asyncOf(chunks)))
    expect(events).toEqual([
      { type: 'tool-call-start', index: 2 },
      { type: 'tool-call-delta', index: 2, fragment: '{"a"' },
    ])
  })

  it('passes refusal text through as text deltas', async () => {
    const events = await collect(
      openaiAdapter(asyncOf([{ choices: [{ index: 0, delta: { refusal: 'unsafe' } }] }]))
    )
    expect(events).toEqual([{ type: 'text-delta', text: 'unsafe' }])
  })

  it('throws on non-JSON data lines', async () => {
    await expect(collect(openaiAdapter(asyncOf(['not json'])))).rejects.toThrow(
      ProviderProtocolError
    )
  })

  it('throws on non-object chunk payloads', async () => {
    await expect(
      collect(openaiAdapter(asyncOf([42]))).catch((e) => {
        throw e
      })
    ).rejects.toThrow(ProviderProtocolError)
  })

  it('throws on malformed tool_calls entries', async () => {
    await expect(
      collect(openaiAdapter(asyncOf([{ choices: [{ delta: { tool_calls: ['x'] } }] }])))
    ).rejects.toThrow(ProviderProtocolError)
  })

  it('throws on malformed choices entries', async () => {
    await expect(collect(openaiAdapter(asyncOf([{ choices: ['x'] }])))).rejects.toThrow(
      ProviderProtocolError
    )
  })
})

describe('anthropicAdapter', () => {
  it('normalizes text and tool_use blocks with fragmented partial JSON', async () => {
    const fragments = chunkString(WEATHER_ARGS, [6, 4, 20, 1])
    const events = await collect(anthropicAdapter(asyncOf(anthropicToolUseEvents(fragments))))
    expect(events).toContainEqual({ type: 'text-delta', text: 'Let me check.' })
    expect(events).toContainEqual({
      type: 'tool-call-start',
      index: 0,
      id: 'toolu_1',
      name: 'get_weather',
    })
    const joined = events
      .filter(
        (e): e is Extract<NormalizedDelta, { type: 'tool-call-delta' }> =>
          e.type === 'tool-call-delta'
      )
      .map((e) => e.fragment)
      .join('')
    expect(joined).toBe(WEATHER_ARGS)
  })

  it('ignores ping, thinking, and signature events', async () => {
    const events = await collect(
      anthropicAdapter(
        asyncOf([
          { type: 'ping' },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking: 'hmm' },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'signature_delta', signature: 'sig' },
          },
          { type: 'unknown_future_event' },
        ])
      )
    )
    expect(events).toEqual([])
  })

  it('stops at message_stop', async () => {
    const events = await collect(
      anthropicAdapter(
        asyncOf([
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
          { type: 'message_stop' },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'b' } },
        ])
      )
    )
    expect(events).toEqual([{ type: 'text-delta', text: 'a' }])
  })

  it('throws on input_json_delta for an unknown block', async () => {
    await expect(
      collect(
        anthropicAdapter(
          asyncOf([
            {
              type: 'content_block_delta',
              index: 3,
              delta: { type: 'input_json_delta', partial_json: '{}' },
            },
          ])
        )
      )
    ).rejects.toThrow(ProviderProtocolError)
  })

  it('throws on provider error events with details', async () => {
    const error = collect(
      anthropicAdapter(asyncOf([{ type: 'error', error: { type: 'overloaded', message: 'x' } }]))
    )
    await expect(error).rejects.toThrow(ProviderProtocolError)
  })

  it('throws on non-object events', async () => {
    await expect(collect(anthropicAdapter(asyncOf([42])))).rejects.toThrow(ProviderProtocolError)
  })

  it('throws on content_block_delta without a delta object', async () => {
    await expect(
      collect(anthropicAdapter(asyncOf([{ type: 'content_block_delta', index: 0 }])))
    ).rejects.toThrow(ProviderProtocolError)
  })
})

describe('geminiAdapter', () => {
  it('normalizes text parts', async () => {
    const events = await collect(geminiAdapter(asyncOf(geminiTextChunks)))
    expect(events).toEqual([
      { type: 'text-delta', text: '{"answer"' },
      { type: 'text-delta', text: ':42}' },
    ])
  })

  it('normalizes function calls into start plus one complete fragment', async () => {
    const events = await collect(geminiAdapter(asyncOf([geminiFunctionCallChunk])))
    expect(events).toEqual([
      { type: 'tool-call-start', index: 0, name: 'get_weather' },
      {
        type: 'tool-call-delta',
        index: 0,
        fragment: JSON.stringify({ location: 'San Francisco', unit: 'celsius' }),
      },
    ])
  })

  it('ignores chunks without candidates', async () => {
    const events = await collect(
      geminiAdapter(asyncOf([{ promptFeedback: { blockReason: 'SAFETY' } }]))
    )
    expect(events).toEqual([])
  })

  it('throws on malformed candidates', async () => {
    await expect(collect(geminiAdapter(asyncOf([{ candidates: ['x'] }])))).rejects.toThrow(
      ProviderProtocolError
    )
  })

  it('throws on malformed parts', async () => {
    await expect(
      collect(geminiAdapter(asyncOf([{ candidates: [{ content: { parts: ['x'] } }] }])))
    ).rejects.toThrow(ProviderProtocolError)
  })

  it('throws on non-object chunks', async () => {
    await expect(collect(geminiAdapter(asyncOf([42])))).rejects.toThrow(ProviderProtocolError)
  })

  it('accepts JSON string payloads', async () => {
    const events = await collect(geminiAdapter(asyncOf([JSON.stringify(geminiTextChunks[0])])))
    expect(events).toEqual([{ type: 'text-delta', text: '{"answer"' }])
  })
})

describe('genericAdapter', () => {
  it('normalizes text and tool-call items', async () => {
    const events = await collect(
      genericAdapter(
        asyncOf([
          { type: 'text', text: 'hi' },
          { type: 'tool-call', index: 0, id: 'c1', name: 'fn', fragment: '{"a"' },
          { type: 'tool-call', fragment: ':1}' },
        ])
      )
    )
    expect(events).toEqual([
      { type: 'text-delta', text: 'hi' },
      { type: 'tool-call-start', index: 0, id: 'c1', name: 'fn' },
      { type: 'tool-call-delta', index: 0, fragment: '{"a"' },
      { type: 'tool-call-delta', index: 0, fragment: ':1}' },
    ])
  })

  it('throws on malformed items', async () => {
    await expect(collect(genericAdapter(asyncOf([42])))).rejects.toThrow(ProviderProtocolError)
    await expect(collect(genericAdapter(asyncOf([{ type: 'text' }])))).rejects.toThrow(
      ProviderProtocolError
    )
    await expect(collect(genericAdapter(asyncOf([{ type: 'text', text: '' }])))).rejects.toThrow(
      ProviderProtocolError
    )
    await expect(
      collect(genericAdapter(asyncOf([{ type: 'tool-call', fragment: '' }])))
    ).rejects.toThrow(ProviderProtocolError)
    await expect(collect(genericAdapter(asyncOf([{ type: 'tool-call' }])))).rejects.toThrow(
      ProviderProtocolError
    )
  })
})
