import type { PartialValidation, ValidationIssue } from '../types.js'
import { UnsupportedSchemaError } from './errors.js'

export interface FinalValidation<T> {
  ok: boolean
  value?: T
  issues: ValidationIssue[]
}

/**
 * Schema adapter contract. Partial validation is optional: when a schema
 * library cannot express it, `validatePartial` returns `null` and the stream
 * simply emits unvalidated partial events.
 */
export interface PartialValidator<T> {
  readonly supportsPartial: boolean
  validatePartial(partial: unknown): PartialValidation | null
  validateFinal(value: unknown): FinalValidation<T>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasStandardProps(value: unknown): value is { '~standard': Record<string, unknown> } {
  return (
    isRecord(value) &&
    isRecord(value['~standard']) &&
    typeof value['~standard'].validate === 'function'
  )
}

function isZodLike(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.safeParse === 'function'
}

/**
 * Resolves a user-supplied schema into a validator.
 *
 * - Zod schemas (v3.24+ / v4) → deep partial validation via structural walking.
 * - Any Standard Schema v1 schema → final validation only.
 * - Anything else → `UnsupportedSchemaError` (fail fast, no silent no-ops).
 */
export function resolveValidator<T = unknown>(schema: unknown): PartialValidator<T> | null {
  if (schema === undefined) return null
  if (isZodLike(schema)) return createZodValidator<T>(schema)
  if (hasStandardProps(schema)) return createStandardValidator<T>(schema)
  throw new UnsupportedSchemaError(
    'schema must be a Zod schema or a Standard Schema v1 schema (see https://standardschema.dev)',
    { received: typeof schema }
  )
}

// ------------------------------------------------------------------- Zod path

/**
 * Zod partial validation strategy: walk the *partial tree* against the schema
 * structure. Only values that are actually present are checked; missing keys
 * are expected (that is what makes a partial). Array elements are validated
 * element-wise so length constraints (e.g. `.min(3)`) do not flag an array
 * that is simply still streaming.
 *
 * Structural introspection uses public Zod APIs only (`.shape`, `.unwrap`,
 * `.element`) with defensive fallbacks, so the library does not depend on
 * Zod internals across minor versions.
 */
function createZodValidator<T>(schema: Record<string, unknown>): PartialValidator<T> {
  return {
    supportsPartial: true,
    validatePartial(partial: unknown): PartialValidation | null {
      const issues: ValidationIssue[] = []
      walkPartial(partial, schema, [], issues, 0)
      return { valid: issues.length === 0, issues }
    },
    validateFinal(value: unknown): FinalValidation<T> {
      const result = safeParse(schema, value)
      if (result.ok) return { ok: true, value: result.data as T, issues: [] }
      return { ok: false, issues: result.issues }
    },
  }
}

function walkPartial(
  partial: unknown,
  schema: Record<string, unknown>,
  path: Array<string | number>,
  issues: ValidationIssue[],
  depth: number
): void {
  if (depth > 64) {
    issues.push({ path, message: 'partial validation stopped: schema nesting exceeds 64 levels' })
    return
  }
  const unwrapped = unwrapSchema(schema)
  const shape = unwrapped.shape
  if (isRecord(shape)) {
    if (!isRecord(partial)) {
      leafCheck(partial, unwrapped, path, issues)
      return
    }
    for (const key of Object.keys(partial)) {
      const childSchema = shape[key]
      if (childSchema === undefined) continue // unknown keys: not flagged during partial validation
      walkPartial(
        partial[key],
        childSchema as Record<string, unknown>,
        [...path, key],
        issues,
        depth + 1
      )
    }
    return
  }
  const element = arrayElementOf(unwrapped)
  if (element !== undefined && Array.isArray(partial)) {
    partial.forEach((entry, i) => {
      walkPartial(entry, element as Record<string, unknown>, [...path, i], issues, depth + 1)
    })
    return
  }
  leafCheck(partial, unwrapped, path, issues)
}

function leafCheck(
  partial: unknown,
  schema: Record<string, unknown>,
  path: Array<string | number>,
  issues: ValidationIssue[]
): void {
  const result = safeParse(schema, partial)
  if (!result.ok) {
    for (const issue of result.issues) {
      issues.push({ path: [...path, ...issue.path], message: issue.message })
    }
  }
}

/** Zod v4 (`_zod.def.type`) and Zod v3 (`_def.typeName`) type identifiers, normalized. */
function typeIdentifierOf(schema: Record<string, unknown>): string | undefined {
  const zod = schema._zod
  if (isRecord(zod) && isRecord(zod.def)) {
    const t = (zod.def as Record<string, unknown>).type
    if (typeof t === 'string') return t.toLowerCase()
  }
  const def = schema._def
  if (isRecord(def)) {
    const typeName = def.typeName
    if (typeof typeName === 'string') {
      return typeName.startsWith('Zod') ? typeName.slice(3).toLowerCase() : typeName.toLowerCase()
    }
  }
  return undefined
}

const WRAPPER_TYPES = new Set(['optional', 'nullable', 'default', 'catch'])

/**
 * Unwraps optional/nullable/default/catch wrappers. Importantly, ZodArray in
 * v4 also has `.unwrap()` (returning the element type) — a blind unwrap chain
 * would corrupt array detection, so unwrapping is restricted to true wrappers.
 */
function unwrapSchema(schema: Record<string, unknown>): Record<string, unknown> {
  let current = schema
  for (let i = 0; i < 8; i++) {
    const id = typeIdentifierOf(current)
    if (id === undefined || !WRAPPER_TYPES.has(id)) return current
    const unwrapped =
      typeof current.unwrap === 'function'
        ? (current.unwrap as () => unknown)()
        : isRecord(current._def) && isRecord(current._def.innerType)
          ? current._def.innerType
          : null
    if (!isRecord(unwrapped)) return current
    current = unwrapped
  }
  return current
}

function arrayElementOf(schema: Record<string, unknown>): Record<string, unknown> | undefined {
  if (isRecord(schema.element)) return schema.element // Zod 4 public `.element`
  if (isRecord(schema._def) && isRecord(schema._def.type)) return schema._def.type // Zod 3 arrays
  return undefined
}

interface SafeParseOutcome {
  ok: boolean
  data?: unknown
  issues: ValidationIssue[]
}

function safeParse(schema: Record<string, unknown>, value: unknown): SafeParseOutcome {
  const result = (schema.safeParse as (input: unknown) => Record<string, unknown>)(value)
  if (result.success === true) return { ok: true, data: result.data, issues: [] }
  const error = result.error
  const rawIssues = isRecord(error) && Array.isArray(error.issues) ? error.issues : []
  return { ok: false, issues: rawIssues.map(mapIssue) }
}

function mapIssue(issue: unknown): ValidationIssue {
  if (!isRecord(issue)) return { path: [], message: String(issue) }
  const rawPath = Array.isArray(issue.path) ? issue.path : []
  return {
    path: rawPath.map((segment) =>
      typeof segment === 'symbol' ? String(segment) : (segment as string | number)
    ),
    message: typeof issue.message === 'string' ? issue.message : 'invalid value',
  }
}

// ------------------------------------------------------- Standard Schema path

/** Standard Schema v1: final validation only — the spec has no partial concept. */
function createStandardValidator<T>(schema: Record<string, unknown>): PartialValidator<T> {
  const props = schema['~standard'] as {
    validate: (value: unknown) => Record<string, unknown> | Promise<Record<string, unknown>>
  }
  return {
    supportsPartial: false,
    validatePartial(): PartialValidation | null {
      return null
    },
    validateFinal(value: unknown): FinalValidation<T> {
      const result = props.validate(value)
      const settled = result instanceof Promise ? null : result
      if (settled !== null) {
        return settleStandardResult<T>(settled)
      }
      // The core is synchronous; async validators are rejected deterministically.
      throw new UnsupportedSchemaError(
        'Standard Schema validators returning promises are not supported by this synchronous validator',
        {}
      )
    },
  }
}

function settleStandardResult<T>(result: Record<string, unknown>): FinalValidation<T> {
  const hasIssues = Array.isArray(result.issues) && result.issues.length > 0
  if (!hasIssues) {
    return { ok: true, value: result.value as T, issues: [] }
  }
  const issues = (result.issues as unknown[]).map((issue) => {
    if (isRecord(issue)) {
      const rawPath = Array.isArray(issue.path) ? issue.path : []
      return {
        path: rawPath.map((segment) =>
          typeof segment === 'symbol' ? String(segment) : (segment as string | number)
        ),
        message: typeof issue.message === 'string' ? issue.message : 'invalid value',
      } satisfies ValidationIssue
    }
    return { path: [], message: String(issue) } satisfies ValidationIssue
  })
  return { ok: false, issues }
}
