/**
 * Repair: recover a complete value from a truncated stream, observably.
 *
 * Run:  npm run build && node examples/repair.mjs
 */
import { createStrictStream, defaultRepairPipeline, genericAdapter } from '../dist/index.js'

// The stream ends before the JSON completes — like a dropped connection.
async function* truncatedProvider() {
  yield { type: 'text', text: '{"location":"Tokyo","temp' }
  yield { type: 'text', text: 'erature":18,"unit":"cel' }
  // ... stream ends here, mid-string
}

const withoutRepair = createStrictStream({ adapter: genericAdapter(truncatedProvider()) })

try {
  for await (const _event of withoutRepair) {
    // unreachable: the stream ends incomplete
  }
} catch (error) {
  console.log('without repair →', error.constructor.name, ':', error.message.slice(0, 60))
}

// Re-run with the default repair pipeline (explicit, bounded, reported).
const withRepair = createStrictStream({
  adapter: genericAdapter(truncatedProvider()),
  repair: defaultRepairPipeline,
})

for await (const event of withRepair) {
  if (event.type === 'repaired-final') {
    console.log('repaired value :', event.value)
    for (const repair of event.repairs) {
      console.log(`  applied fixer  : ${repair.fixer} (${repair.action})`)
    }
  }
}
