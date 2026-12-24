/** Deterministic synthetic provider events for offline tests. */

export async function* asyncOf<T>(items: readonly T[]): AsyncGenerator<T> {
  for (const item of items) yield item
}

export function chunkString(text: string, sizes: readonly number[]): string[] {
  const chunks: string[] = []
  let i = 0
  let j = 0
  while (i < text.length) {
    const size = sizes[j % sizes.length] ?? 1
    chunks.push(text.slice(i, i + size))
    i += size
    j++
  }
  return chunks
}

export const WEATHER_ARGS = '{"location":"San Francisco","unit":"celsius"}'

/** OpenAI chat.completion.chunk objects streaming a text answer. */
export const openaiTextChunks: unknown[] = [
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant' } }],
  },
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: '{"loc' } }],
  },
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: 'ation":"Paris"}' } }],
  },
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  },
  { id: 'c1', object: 'chat.completion.chunk', choices: [], usage: { total_tokens: 12 } },
]

/** OpenAI chunks streaming one tool call with fragmented arguments. */
export function openaiToolCallChunks(fragments: readonly string[]): unknown[] {
  const chunks: unknown[] = [
    {
      id: 'c2',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant' } }],
    },
    {
      id: 'c2',
      object: 'chat.completion.chunk',
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name: 'get_weather', arguments: '' },
              },
            ],
          },
        },
      ],
    },
  ]
  for (const fragment of fragments) {
    chunks.push({
      id: 'c2',
      object: 'chat.completion.chunk',
      choices: [
        { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: fragment } }] } },
      ],
    })
  }
  chunks.push({
    id: 'c2',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
  })
  return chunks
}

/** Raw SSE data-line payloads mirroring `openaiToolCallChunks`. */
export function openaiSseToolCallDataLines(fragments: readonly string[]): string[] {
  const lines: string[] = []
  for (const chunk of openaiToolCallChunks(fragments)) {
    lines.push(JSON.stringify(chunk))
  }
  lines.push('[DONE]')
  return lines
}

/** Anthropic events streaming a text block and a tool_use block. */
export function anthropicToolUseEvents(fragments: readonly string[]): unknown[] {
  const events: unknown[] = [
    { type: 'message_start', message: { id: 'msg_1', role: 'assistant' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me check.' } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} },
    },
  ]
  for (const fragment of fragments) {
    events.push({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: fragment },
    })
  }
  events.push({ type: 'content_block_stop', index: 1 })
  events.push({ type: 'message_delta', delta: { stop_reason: 'tool_use' } })
  events.push({ type: 'message_stop' })
  return events
}

/** Gemini streamGenerateContent chunks streaming a text answer. */
export const geminiTextChunks: unknown[] = [
  { candidates: [{ content: { parts: [{ text: '{"answer"' }] } }] },
  { candidates: [{ content: { parts: [{ text: ':42}' }] } }] },
  { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }] },
]

/** Gemini chunk carrying a complete function call. */
export const geminiFunctionCallChunk: unknown = {
  candidates: [
    {
      content: {
        parts: [
          {
            functionCall: {
              name: 'get_weather',
              args: { location: 'San Francisco', unit: 'celsius' },
            },
          },
        ],
      },
      finishReason: 'STOP',
    },
  ],
}
