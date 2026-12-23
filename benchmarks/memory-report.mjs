/**
 * Memory profile for strictstream.
 *
 * Run with:  node --expose-gc benchmarks/memory-report.mjs
 * (requires `npm run build` first; measures retained heap of the parsing path)
 */
import { IncrementalJsonParser, parseJsonIncrementally } from '../dist/index.js'

function buildNestedJson(targetChars) {
  const entries = []
  let i = 0
  let size = 2
  while (size < targetChars) {
    entries.push(
      `"user${i}":{"name":"User ${i}","email":"user${i}@example.com","tags":["a${i}","b${i}"],"score":${(i % 100) / 7}}`
    )
    size += entries[entries.length - 1].length + 3
    i++
  }
  return `{${entries.join(',')}}`
}

function chunk(text, size) {
  const out = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

function heapUsedMb() {
  globalThis.gc()
  globalThis.gc()
  return process.memoryUsage().heapUsed / 1024 / 1024
}

function measure(label, fn) {
  const before = heapUsedMb()
  const result = fn()
  const after = heapUsedMb()
  console.log(
    `${label.padEnd(46)} heap delta: ${(after - before).toFixed(2)} MB (after: ${after.toFixed(1)} MB)`
  )
  return result
}

console.log(`node ${process.version}\n`)

const payload = buildNestedJson(2_000_000) // ~2 MB of JSON
console.log(`payload: ${payload.length.toLocaleString()} chars\n`)

measure('JSON.parse full buffer', () => JSON.parse(payload))

measure('incremental parse, 1024-char chunks', () => {
  const parser = new IncrementalJsonParser()
  for (const c of chunk(payload, 1024)) parser.feed(c)
  return parser.end()
})

measure('incremental parse + all partial snapshots, 1024-char', () => {
  const parser = new IncrementalJsonParser()
  let snapshots = 0
  for (const c of chunk(payload, 1024)) {
    parser.feed(c)
    if (parser.revision > 0) {
      const _snapshot = parser.partial
      snapshots++
    }
  }
  parser.end()
  console.log(`  (${snapshots} partial snapshots inspected)`)
})

measure('parseJsonIncrementally (one-shot helper)', () => parseJsonIncrementally(payload))
