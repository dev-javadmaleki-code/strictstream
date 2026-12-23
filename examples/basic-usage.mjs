/**
 * Basic usage: stream a structured object from text deltas with Zod validation.
 *
 * Run:  npm run build && node examples/basic-usage.mjs
 */
import { z } from 'zod'
import { createStrictStream, genericAdapter } from '../dist/index.js'

const schema = z.object({
  location: z.string(),
  temperature: z.number(),
  unit: z.string(),
})

// Simulated provider stream: the JSON arrives in arbitrary fragments.
async function* fakeProvider() {
  yield { type: 'text', text: '{"loc' }
  yield { type: 'text', text: 'ation":"San Fra' }
  yield { type: 'text', text: 'ncisco","temperature"' }
  yield { type: 'text', text: ':21,"unit":"celsius"}' }
}

const stream = createStrictStream({
  adapter: genericAdapter(fakeProvider()),
  schema,
})

for await (const event of stream) {
  if (event.type === 'partial') {
    console.log('partial:', event.value, '— valid so far:', event.validation.valid)
  }
  if (event.type === 'final') {
    console.log('validated final:', event.value)
  }
}
