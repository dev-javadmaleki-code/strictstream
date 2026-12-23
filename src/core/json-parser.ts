import type { JsonParseStatus } from '../types.js'

/**
 * Result of a parser interaction. `partial` is a snapshot of everything that
 * has been *fully* parsed so far: completed object entries, completed array
 * elements, and — once the root value is complete — the root itself.
 * Values that are still being streamed (an unterminated string, a number that
 * may grow) are deliberately not exposed; exposing them would present
 * incomplete data as if it were a validated value.
 */
export interface JsonParseResult {
  status: JsonParseStatus
  partial: unknown
  /** Present when status is `invalid`. */
  error?: string
  /** Zero-based character offset of the offending character, when invalid. */
  errorOffset?: number
}

export interface IncrementalJsonParserOptions {
  /** Maximum container nesting depth. Default: 512. */
  maxDepth?: number
}

type ObjectFrame = {
  kind: 'object'
  value: Record<string, unknown>
  pendingKey: string | null
  sawEntry: boolean
}

type ArrayFrame = {
  kind: 'array'
  value: unknown[]
  sawEntry: boolean
}

type ContainerFrame = ObjectFrame | ArrayFrame

type ParserState =
  | 'before-root'
  | 'expect-value'
  | 'in-string'
  | 'in-escape'
  | 'in-unicode-escape'
  | 'in-number'
  | 'in-literal'
  | 'after-key'
  | 'after-value'
  | 'expect-key'
  | 'after-root'

const NUMBER_PREFIX = /^-?(0|[1-9][0-9]*)?(\.[0-9]*)?([eE][+-]?[0-9]*)?$/
const NUMBER_FULL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
}

/**
 * A stateful, character-level incremental JSON parser.
 *
 * - Accepts arbitrary chunk boundaries (fragments may split tokens, escapes,
 *   and surrogate pairs).
 * - Distinguishes *incomplete* input (more characters may complete the value),
 *   *invalid* input (no possible continuation could ever be valid), and
 *   *complete* input.
 * - Maintains a partial value tree containing only fully-parsed values.
 * - Increments `revision` every time the partial value tree gains a value,
 *   letting consumers avoid re-deriving unchanged snapshots.
 *
 * The parser accepts lone UTF-16 surrogates, matching `JSON.parse` semantics
 * rather than the stricter RFC 8259 position; see docs/DECISIONS.md.
 */
export class IncrementalJsonParser {
  private state: ParserState = 'before-root'
  private readonly stack: ContainerFrame[] = []
  private stringBuffer = ''
  private stringIsKey = false
  private escapeBuffer = ''
  private numberBuffer = ''
  private literalBuffer = ''
  private pendingHighSurrogate: string | null = null
  private root: unknown = undefined
  private rootDone = false
  private status: JsonParseStatus = 'incomplete'
  private errorMessage: string | undefined
  private errorOffsetValue: number | undefined
  private charsFedCount = 0
  private revisionCount = 0
  private readonly maxDepth: number

  constructor(options: IncrementalJsonParserOptions = {}) {
    this.maxDepth = options.maxDepth ?? 512
  }

  /** Current status; stays `incomplete` until `end()` confirms completion. */
  get currentStatus(): JsonParseStatus {
    return this.status
  }

  /** Snapshot of fully-parsed values so far. */
  get partial(): unknown {
    return this.snapshot()
  }

  get error(): string | undefined {
    return this.errorMessage
  }

  get errorOffset(): number | undefined {
    return this.errorOffsetValue
  }

  /** Total characters fed so far. */
  get charsFed(): number {
    return this.charsFedCount
  }

  /** Monotonic counter incremented whenever a new value completes. */
  get revision(): number {
    return this.revisionCount
  }

  /** True once the root value itself has finished parsing. */
  get isRootDone(): boolean {
    return this.rootDone
  }

  /**
   * Feed a fragment. Fragments may split tokens at any character boundary.
   * Returns the current status and partial snapshot; never throws for invalid
   * input — check the returned `status` and `error`.
   */
  feed(chunk: string): JsonParseResult {
    if (this.status === 'invalid') return this.invalidResult()
    if (this.status === 'complete') {
      // Only whitespace may follow a completed root value.
      for (const ch of chunk) {
        this.charsFedCount++
        if (!isWhitespace(ch)) {
          this.fail('unexpected characters after a completed JSON value')
          return this.invalidResult()
        }
      }
      return this.okResult()
    }
    if (typeof chunk !== 'string') {
      this.status = 'invalid'
      this.errorMessage = 'feed() expects a string chunk'
      this.errorOffsetValue = this.charsFedCount
      return this.invalidResult()
    }
    for (const ch of chunk) {
      this.charsFedCount++
      if (this.step(ch)) return this.invalidResult()
    }
    return this.okResult()
  }

  /**
   * Signals that no more input will arrive.
   * - Finished cleanly → `complete`.
   * - Unterminated strings/containers → `incomplete` (the caller may repair).
   * - No value at all, or a structurally impossible state → `invalid`.
   */
  end(): JsonParseResult {
    if (this.status === 'invalid') return this.invalidResult()
    if (this.status === 'complete') return this.okResult()
    if (this.state === 'before-root') {
      this.fail('empty input: no JSON value was received')
      return this.invalidResult()
    }
    if (this.state === 'in-number' && NUMBER_FULL.test(this.numberBuffer)) {
      // A complete number was buffered but the stream ended immediately
      // after it (e.g. the fragment "123" for the root value).
      const value = Number(this.numberBuffer)
      this.numberBuffer = ''
      this.emitValue(value)
    }
    if (this.state === 'after-root') {
      this.status = 'complete'
      return this.okResult()
    }
    this.status = 'incomplete'
    return this.okResult()
  }

  // ---------------------------------------------------------------- internals

  private step(ch: string): boolean {
    switch (this.state) {
      case 'before-root':
      case 'expect-value':
        return this.beginValue(ch)
      case 'expect-key':
        return this.expectKey(ch)
      case 'in-string':
        return this.inString(ch)
      case 'in-escape':
        return this.inEscape(ch)
      case 'in-unicode-escape':
        return this.inUnicodeEscape(ch)
      case 'in-number':
        return this.inNumber(ch)
      case 'in-literal':
        return this.inLiteral(ch)
      case 'after-key':
        return this.afterKey(ch)
      case 'after-value':
        return this.afterValue(ch)
      case 'after-root':
        if (isWhitespace(ch)) return false
        return this.fail('unexpected characters after a completed JSON value')
    }
  }

  private beginValue(ch: string): boolean {
    if (isWhitespace(ch)) return false
    if (ch === '{') {
      if (this.stack.length + 1 > this.maxDepth) {
        return this.fail(`maximum nesting depth of ${this.maxDepth} exceeded`)
      }
      this.stack.push({ kind: 'object', value: {}, pendingKey: null, sawEntry: false })
      this.state = 'expect-key'
      return false
    }
    if (ch === '[') {
      if (this.stack.length + 1 > this.maxDepth) {
        return this.fail(`maximum nesting depth of ${this.maxDepth} exceeded`)
      }
      this.stack.push({ kind: 'array', value: [], sawEntry: false })
      this.state = 'expect-value'
      return false
    }
    if (ch === ']') {
      const frame = this.topFrame()
      if (frame === undefined || frame.kind !== 'array') {
        return this.fail('unexpected "]"')
      }
      if (frame.sawEntry) return this.fail('unexpected "]" (trailing comma or extra entry)')
      return this.closeContainer()
    }
    if (ch === '"') {
      this.stringBuffer = ''
      this.stringIsKey = false
      this.pendingHighSurrogate = null
      this.state = 'in-string'
      return false
    }
    if (ch === '-' || isDigit(ch)) {
      this.numberBuffer = ch
      this.state = 'in-number'
      return false
    }
    if (ch === 't' || ch === 'f' || ch === 'n') {
      this.literalBuffer = ch
      this.state = 'in-literal'
      return false
    }
    return this.fail(`expected a JSON value but received ${display(ch)}`)
  }

  private expectKey(ch: string): boolean {
    if (isWhitespace(ch)) return false
    if (ch === '"') {
      this.stringBuffer = ''
      this.stringIsKey = true
      this.pendingHighSurrogate = null
      this.state = 'in-string'
      return false
    }
    if (ch === '}') {
      const frame = this.topFrame()
      if (frame === undefined || frame.kind !== 'object') {
        return this.fail('unexpected "}"')
      }
      if (frame.sawEntry) return this.fail('unexpected "}" (trailing comma or extra entry)')
      return this.closeContainer()
    }
    return this.fail(`expected an object key or "}" but received ${display(ch)}`)
  }

  private inString(ch: string): boolean {
    if (ch === '"') {
      this.finishString()
      return false
    }
    if (ch === '\\') {
      this.state = 'in-escape'
      return false
    }
    if (ch.charCodeAt(0) < 0x20) {
      return this.fail('unescaped control character inside a string')
    }
    this.stringBuffer += ch
    return false
  }

  private inEscape(ch: string): boolean {
    if (ch === 'u') {
      this.escapeBuffer = ''
      this.state = 'in-unicode-escape'
      return false
    }
    const mapped = ESCAPES[ch]
    if (mapped === undefined) {
      return this.fail(`invalid escape sequence "\\${ch}"`)
    }
    this.appendStringChar(mapped)
    this.state = 'in-string'
    return false
  }

  private inUnicodeEscape(ch: string): boolean {
    if (!isHexDigit(ch)) {
      return this.fail(`invalid hex digit in unicode escape: ${display(ch)}`)
    }
    this.escapeBuffer += ch
    if (this.escapeBuffer.length === 4) {
      const code = parseInt(this.escapeBuffer, 16)
      this.state = 'in-string'
      if (code >= 0xdc00 && code <= 0xdfff && this.pendingHighSurrogate !== null) {
        // Valid surrogate pair → combined (possibly astral) code point.
        const high = this.pendingHighSurrogate.charCodeAt(0)
        const combined = 0x10000 + ((high - 0xd800) << 10) + (code - 0xdc00)
        this.pendingHighSurrogate = null
        // fromCodePoint, not fromCharCode: the result may exceed 16 bits.
        this.stringBuffer += String.fromCodePoint(combined)
      } else {
        this.flushPendingHighSurrogate()
        if (code >= 0xd800 && code <= 0xdbff) {
          this.pendingHighSurrogate = String.fromCharCode(code)
        } else {
          this.stringBuffer += String.fromCharCode(code)
        }
      }
    }
    return false
  }

  private inNumber(ch: string): boolean {
    if (isNumberChar(ch) && NUMBER_PREFIX.test(this.numberBuffer + ch)) {
      this.numberBuffer += ch
      return false
    }
    // `ch` terminates the number (or the number is already malformed).
    if (!NUMBER_FULL.test(this.numberBuffer)) {
      return this.fail(`malformed number "${this.numberBuffer}"`)
    }
    const value = Number(this.numberBuffer)
    this.numberBuffer = ''
    this.emitValue(value)
    // Re-dispatch the terminating character in the post-value state.
    return this.step(ch)
  }

  private inLiteral(ch: string): boolean {
    this.literalBuffer += ch
    if (literalFor(this.literalBuffer) !== undefined) {
      const value = literalFor(this.literalBuffer)
      this.literalBuffer = ''
      this.emitValue(value)
      return false
    }
    if (
      'true'.startsWith(this.literalBuffer) ||
      'false'.startsWith(this.literalBuffer) ||
      'null'.startsWith(this.literalBuffer)
    ) {
      return false
    }
    return this.fail(`invalid literal "${this.literalBuffer}"`)
  }

  private afterKey(ch: string): boolean {
    if (isWhitespace(ch)) return false
    if (ch === ':') {
      this.state = 'expect-value'
      return false
    }
    return this.fail(`expected ":" after an object key but received ${display(ch)}`)
  }

  private afterValue(ch: string): boolean {
    if (isWhitespace(ch)) return false
    const frame = this.topFrame()
    if (frame === undefined) {
      return this.fail(`unexpected ${display(ch)} after a completed JSON value`)
    }
    if (ch === ',') {
      frame.sawEntry = true
      this.state = frame.kind === 'object' ? 'expect-key' : 'expect-value'
      return false
    }
    if (ch === '}' && frame.kind === 'object') return this.closeContainer()
    if (ch === ']' && frame.kind === 'array') return this.closeContainer()
    return this.fail(`expected "," or a closing delimiter but received ${display(ch)}`)
  }

  // ------------------------------------------------------------- value wiring

  private appendStringChar(ch: string): void {
    this.stringBuffer += ch
  }

  private flushPendingHighSurrogate(): void {
    if (this.pendingHighSurrogate !== null) {
      // Lone surrogate halves are kept, matching JSON.parse behavior.
      this.stringBuffer += this.pendingHighSurrogate
      this.pendingHighSurrogate = null
    }
  }

  private finishString(): void {
    this.flushPendingHighSurrogate()
    const value = this.stringBuffer
    this.stringBuffer = ''
    if (this.stringIsKey) {
      const frame = this.topFrame()
      if (frame !== undefined && frame.kind === 'object') {
        frame.pendingKey = value
        this.state = 'after-key'
      } else {
        this.fail('internal error: object key parsed outside an object')
      }
      return
    }
    this.emitValue(value)
  }

  private emitValue(value: unknown): void {
    this.revisionCount++
    const frame = this.topFrame()
    if (frame === undefined) {
      this.root = value
      this.rootDone = true
      this.state = 'after-root'
      return
    }
    if (frame.kind === 'object') {
      frame.value[frame.pendingKey!] = value
      frame.pendingKey = null
      frame.sawEntry = true
    } else {
      frame.value.push(value)
      frame.sawEntry = true
    }
    this.state = 'after-value'
  }

  private closeContainer(): boolean {
    const frame = this.stack.pop()!
    this.revisionCount++
    const parent = this.topFrame()
    if (parent === undefined) {
      this.root = frame.value
      this.rootDone = true
      this.state = 'after-root'
    } else {
      // Attach the closed container to its parent entry.
      if (parent.kind === 'object') {
        parent.value[parent.pendingKey!] = frame.value
        parent.pendingKey = null
        parent.sawEntry = true
      } else {
        parent.value.push(frame.value)
        parent.sawEntry = true
      }
      this.state = 'after-value'
    }
    return false
  }

  private topFrame(): ContainerFrame | undefined {
    return this.stack[this.stack.length - 1]
  }

  // ------------------------------------------------------------------ results

  private fail(message: string): boolean {
    this.status = 'invalid'
    this.errorMessage = message
    this.errorOffsetValue = this.charsFedCount - 1
    return true
  }

  /**
   * Results carry a lazy `partial` getter: building a snapshot is opt-in for
   * the caller, so `feed()` stays O(chunk) even when fragments are tiny.
   */
  private okResult(): JsonParseResult {
    const snapshot = (): unknown => this.snapshot()
    return {
      status: this.status,
      get partial(): unknown {
        return snapshot()
      },
    }
  }

  private invalidResult(): JsonParseResult {
    const snapshot = (): unknown => this.snapshot()
    const message = this.errorMessage
    const offset = this.errorOffsetValue
    return {
      status: 'invalid' as const,
      get partial(): unknown {
        return snapshot()
      },
      get error(): string | undefined {
        return message
      },
      get errorOffset(): number | undefined {
        return offset
      },
    }
  }

  private snapshotCache: unknown = undefined
  private snapshotCachedAt = -1

  /**
   * Builds a stable snapshot by cloning the active container chain (shallow
   * copies — completed siblings are shared, and they are never mutated
   * again). Snapshots are cached per revision because completed values only
   * change when the revision changes.
   */
  private snapshot(): unknown {
    if (this.rootDone) return this.root
    if (this.snapshotCachedAt === this.revisionCount) return this.snapshotCache
    if (this.stack.length === 0) {
      this.snapshotCache = undefined
      this.snapshotCachedAt = this.revisionCount
      return undefined
    }
    let current: unknown =
      this.stack[this.stack.length - 1]!.kind === 'object'
        ? { ...(this.stack[this.stack.length - 1] as ObjectFrame).value }
        : [...(this.stack[this.stack.length - 1] as ArrayFrame).value]
    for (let i = this.stack.length - 2; i >= 0; i--) {
      const frame = this.stack[i]!
      if (frame.kind === 'object') {
        const copy = { ...frame.value }
        copy[frame.pendingKey as string] = current
        current = copy
      } else {
        current = [...frame.value, current]
      }
    }
    this.snapshotCache = current
    this.snapshotCachedAt = this.revisionCount
    return current
  }
}

function literalFor(buffer: string): unknown | undefined {
  if (buffer === 'true') return true
  if (buffer === 'false') return false
  if (buffer === 'null') return null
  return undefined
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isHexDigit(ch: string): boolean {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
}

function isNumberChar(ch: string): boolean {
  return isDigit(ch) || ch === '.' || ch === 'e' || ch === 'E' || ch === '+' || ch === '-'
}

function display(ch: string): string {
  return JSON.stringify(ch)
}

/** Convenience: parse a complete JSON string incrementally. */
export function parseJsonIncrementally(text: string): JsonParseResult {
  const parser = new IncrementalJsonParser()
  const fed = parser.feed(text)
  if (fed.status === 'invalid') return fed
  return parser.end()
}
