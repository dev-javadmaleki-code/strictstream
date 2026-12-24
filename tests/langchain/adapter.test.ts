/**
 * LangChain adapter tests. `@langchain/core` is installed as a dev
 * dependency (and an optional peer dependency for consumers); these tests
 * feed real AIMessageChunk streams through the adapter into the real
 * createStrictStream pipeline — no network, fully deterministic.
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AIMessageChunk } from '@langchain/core/messages'

import {
  createStrictStream,
  defaultRepairPipeline,
  type NormalizedDelta,
  type StrictStreamEvent,
} from '../../src/index.js'
import { langchainAdapter } from '../../src/langchain/index.js'
import { asyncOf, chunkString } from '../fixtures/synthetic.js'

const USER_JSON = '{"name":"Ada","langs":["ts","rust"],"score":42}'

function chunkStream(text: string, sizes: number[]) {
  return asyncOf(chunkString(text, sizes).map((part) => new AIMessageChunk({ content: part })))
}

async function collect<T>(events: AsyncIterable<StrictStreamEvent<T>>) {
  const out: StrictStreamEvent<T>[] = []
  for await (const event of events) out.push(event)
  return out
}

describe('langchainAdapter (LangChain adapter)', () => {
  it('feeds AIMessageChunk text streams into createStrictStream', async () => {
    const events = await collect(
      createStrictStream({
        adapter: langchainAdapter(chunkStream(USER_JSON, [10, 5, 3, 2])),
        schema: z.object({
          name: z.string(),
          langs: z.array(z.string()),
          score: z.number(),
        }),
      })
    )
    const finals = events.filter((e) => e.type === 'final')
    expect(finals).toHaveLength(1)
    expect((finals[0] as { value: unknown }).value).toEqual({
      name: 'Ada',
      langs: ['ts', 'rust'],
      score: 42,
    })
    // partial events flowed while streaming
    expect(events.some((e) => e.type === 'partial')).toBe(true)
  })

  it('is chunk-boundary invariant: any split yields the same final value', async () => {
    const schema = z.object({ name: z.string(), score: z.number() })
    const oneChunk = await collect(
      createStrictStream({ adapter: langchainAdapter(chunkStream(USER_JSON, [999])), schema })
    )
    const manyChunks = await collect(
      createStrictStream({
        adapter: langchainAdapter(chunkStream(USER_JSON, [1, 7, 13, 4, 11, 2])),
        schema,
      })
    )
    const one = (oneChunk[oneChunk.length - 1] as { value: unknown }).value
    const many = (manyChunks[manyChunks.length - 1] as { value: unknown }).value
    expect(many).toEqual(one)
  })

  it('normalizes tool_call_chunks into tool-call events', async () => {
    const source = asyncOf([
      new AIMessageChunk({
        content: '',
        tool_call_chunks: [{ name: 'get_weather', args: '', id: 'call-1', index: 0 }],
      }),
      new AIMessageChunk({
        content: '',
        tool_call_chunks: [{ args: '{"city":"Paris"}', index: 0 }],
      }),
    ])
    const deltas: NormalizedDelta[] = []
    for await (const delta of langchainAdapter(source)) deltas.push(delta)
    expect(deltas).toEqual([
      { type: 'tool-call-start', index: 0, id: 'call-1', name: 'get_weather' },
      { type: 'tool-call-delta', index: 0, fragment: '{"city":"Paris"}' },
    ])
  })

  it('flattens content blocks and skips empty fragments', async () => {
    const source = asyncOf([
      new AIMessageChunk({ content: '' }), // skipped
      new AIMessageChunk({ content: [{ type: 'text', text: '{"a"' }] }),
      new AIMessageChunk({ content: [{ type: 'text', text: ':1}' }] }),
    ])
    const events = await collect(
      createStrictStream({
        adapter: langchainAdapter(source),
        schema: z.object({ a: z.number() }),
      })
    )
    expect((events[events.length - 1] as { value: unknown }).value).toEqual({ a: 1 })
  })

  it('runs the repair pipeline over truncated LangChain streams', async () => {
    const truncated = USER_JSON.slice(0, 26) // '{"name":"Ada","langs":["ts' — cut mid-string
    const events = await collect(
      createStrictStream({
        adapter: langchainAdapter(chunkStream(truncated, [8, 8, 6])),
        repair: defaultRepairPipeline,
        schema: z.object({ name: z.string() }).passthrough(),
      })
    )
    const repaired = events.find((e) => e.type === 'repaired-final')
    expect(repaired).toBeDefined()
    expect((repaired as { value: unknown }).value).toEqual({ name: 'Ada', langs: ['ts'] })
  })
})
