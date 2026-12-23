/**
 * Tool-call arguments: parse fragmented OpenAI tool-call argument deltas.
 *
 * Run:  npm run build && node examples/tool-call-arguments.mjs
 */
import { z } from 'zod'
import { createStrictStream, openaiAdapter } from '../dist/index.js'

const argsSchema = z.object({
  location: z.string(),
  unit: z.enum(['celsius', 'fahrenheit']),
})

// Simulated OpenAI stream (chunk objects as the SDK yields them).
function fakeOpenAiStream() {
  const fragments = ['{"loc', 'ation":"Par', 'is","un', 'it":"celsius"}']
  const chunks = [
    {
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
      choices: [
        { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: fragment } }] } },
      ],
    })
  }
  chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
  return chunks
}

const stream = createStrictStream({
  adapter: openaiAdapter(fakeOpenAiStream()),
  select: { toolCall: 'first' },
  schema: argsSchema,
  limits: { maxBytes: 4_096 },
})

for await (const event of stream) {
  if (event.type === 'partial') console.log('args so far:', event.value)
  if (event.type === 'final') console.log('execute tool with:', event.value)
}
