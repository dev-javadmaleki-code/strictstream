/**
 * strictstream benchmark suite.
 *
 * Run with:  npm run build && npm run bench
 *
 * Uses tinybench (the same engine Vitest used for benchmarking) directly, so
 * results are independent of the test-runner version. Warm-up iterations run
 * before measurement; results report mean, standard deviation, and percentiles.
 */
import { Bench } from 'tinybench'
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

const payload = buildNestedJson(200_000)
const medium = buildNestedJson(50_000)
const small = payload.slice(0, 20_000)

const bench = new Bench({ warmupIterations: 10, time: 500 })

bench
  .add('JSON.parse full buffer (200 KB)', () => {
    JSON.parse(payload)
  })
  .add('incremental parse, 1024-char chunks (200 KB)', () => {
    const parser = new IncrementalJsonParser()
    for (const c of chunk(payload, 1024)) parser.feed(c)
    parser.end()
  })
  .add('incremental parse, 16-char chunks (200 KB)', () => {
    const parser = new IncrementalJsonParser()
    for (const c of chunk(payload, 16)) parser.feed(c)
    parser.end()
  })
  .add('incremental parse, 1-char chunks (200 KB)', () => {
    const parser = new IncrementalJsonParser()
    for (const c of chunk(payload, 1)) parser.feed(c)
    parser.end()
  })
  .add('parseJsonIncrementally one-shot helper (200 KB)', () => {
    parseJsonIncrementally(payload)
  })
  .add('chars to first partial, 16-char chunks (20 KB)', () => {
    const parser = new IncrementalJsonParser()
    for (const c of chunk(small, 16)) {
      parser.feed(c)
      if (parser.revision > 0) break
    }
  })
  .add('chars to first partial, 1024-char chunks (20 KB)', () => {
    const parser = new IncrementalJsonParser()
    for (const c of chunk(small, 1024)) {
      parser.feed(c)
      if (parser.revision > 0) break
    }
  })

const mediumFragments = chunk(medium, 32)
bench.add('raw parser, 50 KB in 32-char chunks (baseline)', () => {
  const parser = new IncrementalJsonParser()
  for (const f of mediumFragments) parser.feed(f)
  parser.end()
})

// Stream-pipeline benches need the async pipeline from dist/index.js.
const { createStrictStream, genericAdapter } = await import('../dist/index.js')

bench
  .add('lazy pipeline, 50 KB in 32-char deltas', async () => {
    async function* source() {
      for (const f of mediumFragments) yield { type: 'text', text: f }
    }
    for await (const _event of createStrictStream({ adapter: genericAdapter(source()) })) {
      // drain
    }
  })
  .add('buffered pipeline (capacity 16), 50 KB in 32-char deltas', async () => {
    async function* source() {
      for (const f of mediumFragments) yield { type: 'text', text: f }
    }
    for await (const _event of createStrictStream({
      adapter: genericAdapter(source()),
      buffer: { capacity: 16, overflow: 'block' },
    })) {
      // drain
    }
  })

await bench.run()

console.log(`\nstrictstream benchmarks — node ${process.version}`)
console.log(
  `payloads: ${payload.length.toLocaleString()} chars / ${medium.length.toLocaleString()} chars\n`
)

const header =
  'benchmark'.padEnd(48) +
  'ops/sec'.padStart(12) +
  '  avg (ms)'.padStart(12) +
  '  p99 (ms)'.padStart(10)
console.log(header)
console.log('-'.repeat(header.length))
for (const task of bench.tasks) {
  const result = task.result
  if (result === undefined || result.state !== 'completed') {
    console.log(`${task.name.padEnd(48)}${result?.state ?? 'skipped'}`)
    continue
  }
  const ops = Math.round(result.throughput.mean)
  console.log(
    task.name.padEnd(48) +
      ops.toLocaleString().padStart(12) +
      result.latency.mean.toFixed(4).padStart(12) +
      result.latency.p99.toFixed(4).padStart(10)
  )
}
