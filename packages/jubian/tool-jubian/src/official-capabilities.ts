/**
 * Compare a single official MCP catalogue to the host's read, draft and change declarations.
 * Descriptions and example values are untrusted prose, never evidence of an input type.
 */
import { describeOfficialDraft, officialDraftNames } from './official-draft.ts'
import { officialChangeNames, officialImageFields } from './official-change-input.ts'
import { describeOfficialRead, officialReadNames } from './official-read.ts'
import { OfficialMcpError } from './official-transport.ts'

type Fields = Record<string, { type: string; required: boolean }>
type Status = 'matching_declaration' | 'details_missing' | 'changed' | 'missing' | 'unsupported'
type Difference = 'tool_missing' | 'field_added' | 'field_missing' | 'required_changed' | 'type_changed'
  | 'details_missing' | 'nested_declaration' | 'unsupported_schema'
type Entry = { name: string; status: Status; differences: Difference[] }
type Comparison = {
  scope: 'catalog_input_schema_only'
  advertised: number
  outside_scope: number
  reads: Entry[]
  drafts: Entry[]
  changes: Entry[]
  counts: Record<Status, number>
}

const annotations = new Set(['description', 'title', '$schema', '$comment', 'examples'])
const primitiveTypes = new Set(['string', 'integer', 'number', 'boolean', 'null'])

function invalid(): never {
  throw new OfficialMcpError('JUBIAN_MCP_PROTOCOL')
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function requiredNames(value: unknown): Set<string> {
  if (value === undefined) return new Set()
  if (!Array.isArray(value) || value.length > 1024) invalid()
  const names = new Set<string>()
  for (const name of value) {
    if (typeof name !== 'string' || names.has(name)) invalid()
    names.add(name)
  }
  return names
}

/**
 * The reviewed catalogue declares no array element or object member shapes
 * inside these inputs. New nested declarations need review, even if they happen
 * to resemble the narrower local draft rules. Never resolve a remote schema.
 */
function inspect(node: unknown, changes: Set<Difference>, depth: number, budget: { left: number }): void {
  if (depth > 32 || --budget.left < 0) invalid()
  if (typeof node === 'boolean') {
    changes.add('unsupported_schema')
    return
  }
  if (!record(node)) invalid()
  const type = node.type
  for (const key of Object.keys(node)) {
    if (key === 'type' || annotations.has(key)) continue
    if (type === 'object' && (key === 'properties' || key === 'required')) continue
    if (type === 'array' && key === 'items') continue
    changes.add('unsupported_schema')
  }
  if (type === undefined) {
    changes.add('details_missing')
  } else if (type === 'object') {
    const required = requiredNames(node.required)
    if (node.properties === undefined) {
      if (depth && required.size) changes.add('nested_declaration')
      changes.add('details_missing')
      return
    }
    if (!record(node.properties)) invalid()
    if (depth) changes.add('nested_declaration')
    for (const child of Object.values(node.properties)) inspect(child, changes, depth + 1, budget)
  } else if (type === 'array') {
    if (node.items === undefined) changes.add('details_missing')
    else if (Array.isArray(node.items)) changes.add('unsupported_schema')
    else {
      changes.add('nested_declaration')
      inspect(node.items, changes, depth + 1, budget)
    }
  } else if (typeof type !== 'string' || !primitiveTypes.has(type)) {
    changes.add('unsupported_schema')
  }
}

function catalogue(value: unknown) {
  if (!record(value) || !Array.isArray(value.tools) || value.tools.length > 256) invalid()
  const tools = new Map<string, { schema: Record<string, unknown>; changes: Set<Difference> }>()
  const budget = { left: 100_000 }
  for (const tool of value.tools) {
    if (!record(tool) || typeof tool.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/u.test(tool.name)
      || tools.has(tool.name) || (tool.description !== undefined && typeof tool.description !== 'string')
      || !record(tool.inputSchema) || tool.inputSchema.type !== 'object') invalid()
    const changes = new Set<Difference>()
    inspect(tool.inputSchema, changes, 0, budget)
    tools.set(tool.name, { schema: tool.inputSchema, changes })
  }
  return tools
}

function compareFields(schema: Record<string, unknown>, fields: Fields, changes: Set<Difference>): void {
  if (schema.properties === undefined && schema.required === undefined) return
  const required = requiredNames(schema.required)
  const expected = Object.keys(fields).filter(name => fields[name]?.required)
  if (required.size !== expected.length || expected.some(name => !required.has(name))) changes.add('required_changed')
  if (!record(schema.properties)) return
  for (const key of Object.keys(schema.properties)) {
    if (!Object.hasOwn(fields, key)) changes.add('field_added')
  }
  for (const [name, field] of Object.entries(fields)) {
    if (!Object.hasOwn(schema.properties, name)) {
      changes.add('field_missing')
      continue
    }
    const supplied = schema.properties[name]
    if (record(supplied) && typeof supplied.type === 'string' && supplied.type !== field.type) changes.add('type_changed')
  }
}

function status(changes: Set<Difference>): Status {
  if (changes.has('unsupported_schema')) return 'unsupported'
  if (!changes.size) return 'matching_declaration'
  if (changes.size === 1 && changes.has('details_missing')) return 'details_missing'
  return 'changed'
}

/**
 * Compare only declared input names, unconditional requirements, types and nested
 * structure. No network or credential access. A match conveys no account identity,
 * price, write permission, job acceptance or production verification.
 * @param catalog - The bounded tools result returned by a single official MCP discovery.
 * @returns Local names and difference categories, with counts for other advertised tools.
 * @throws {OfficialMcpError} JUBIAN_MCP_PROTOCOL for malformed, duplicated or oversized catalogue entries.
 */
export function compareOfficialCapabilities(catalog: unknown): Comparison {
  try {
    const tools = catalogue(catalog)
    const counts: Record<Status, number> = { matching_declaration: 0, details_missing: 0, changed: 0, missing: 0, unsupported: 0 }
    const compare = (name: string, fields: Fields): Entry => {
      const supplied = tools.get(name)
      if (!supplied) {
        counts.missing++
        return { name, status: 'missing', differences: ['tool_missing'] }
      }
      const { schema, changes } = supplied
      compareFields(schema, fields, changes)
      const result = status(changes)
      counts[result]++
      return { name, status: result, differences: [...changes].sort() }
    }
    const reads = officialReadNames.map(name => compare(name, describeOfficialRead(name).fields))
    // Count each provider method once. Local project and version requirements do not change its wire schema.
    const changes = officialChangeNames.map(name => compare(name,
      name === 'generate_image' ? officialImageFields : describeOfficialDraft(name).fields))
    const drafts = changes.filter(entry => officialDraftNames.some(name => name === entry.name))
      .map(entry => ({ ...entry, differences: [...entry.differences] }))
    return {
      scope: 'catalog_input_schema_only' as const,
      advertised: tools.size,
      outside_scope: tools.size - reads.length - changes.length + counts.missing,
      reads, drafts, changes, counts,
    }
  } catch {
    // Even a malformed object that throws on inspection must not expose its exception.
    invalid()
  }
}
