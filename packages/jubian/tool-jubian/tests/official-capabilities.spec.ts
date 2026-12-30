/** Synthetic protocol examples keep private catalogue content outside the product. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compareOfficialCapabilities } from '../src/official-capabilities.ts'
import { callOfficialMcp } from '../src/official-transport.ts'

const marker = 'untrusted_private_value'
const integer = { type: 'integer' }
const balance = 'get_balance'
const quota = 'get_quota_user_available'
const video = 'generate_video'

function tool(name: string, properties: Record<string, unknown> = {}, required: string[] = []) {
  return { name, description: marker, inputSchema: { type: 'object', properties, required } }
}

function entry(name: string, inputSchema: unknown) {
  const report = compareOfficialCapabilities({ tools: [{ name, inputSchema }] })
  expect(JSON.stringify(report)).not.toContain(marker)
  return [...report.reads, ...report.drafts].find(item => item.name === name)
}

afterEach(() => vi.unstubAllGlobals())

describe('official Jubian input declarations', () => {
  it('compares an offline SDK catalogue without calling tools or echoing untrusted fields', async () => {
    const methods: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (typeof init.body !== 'string') throw new Error('Expected an MCP request')
      const rpc: unknown = JSON.parse(init.body)
      if (typeof rpc !== 'object' || !rpc || !('method' in rpc) || typeof rpc.method !== 'string') throw new Error('Missing method')
      methods.push(rpc.method)
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (!('id' in rpc) || !['initialize', 'tools/list'].includes(rpc.method)) throw new Error('Unexpected MCP method')
      const result = rpc.method === 'initialize'
        ? { protocolVersion: '2025-03-26', serverInfo: { name: 'fixture', version: '1' }, capabilities: { tools: {} } }
        : { tools: [
          tool(balance), tool(quota, { userId: { ...integer, description: marker } }, ['userId']),
          tool(marker, { [marker]: integer }),
          tool(video, { scriptId: integer, storyboardIds: { type: 'array', description: marker } }, ['storyboardIds']),
        ] }
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result })
    })
    const result = compareOfficialCapabilities(await callOfficialMcp('offline-catalogue-key', null))
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list'])
    expect(result.scope).toBe('catalog_input_schema_only')
    expect(result.advertised).toBe(4)
    expect(result.outside_scope).toBe(1)
    expect(result.counts).toEqual({ matching_declaration: 2, details_missing: 1, missing: 21, changed: 0, unsupported: 0 })
    expect(result.reads).toHaveLength(17)
    expect(result.drafts).toHaveLength(6)
    expect(result.changes).toHaveLength(7)
    expect(result.drafts.find(item => item.name === video)).toEqual({ name: video, status: 'details_missing', differences: ['details_missing'] })
    expect(JSON.stringify(result)).not.toContain(marker)
    expect(Object.keys(result).sort()).toEqual(['advertised', 'changes', 'counts', 'drafts', 'outside_scope', 'reads', 'scope'])
  })

  it('reports missing tools without treating a similarly named tool as an alias', () => {
    const result = compareOfficialCapabilities({ tools: [tool(balance.toUpperCase())] })
    expect(result.outside_scope).toBe(1)
    expect(result.counts.missing).toBe(24)
    expect(result.reads.find(item => item.name === balance)).toEqual({ name: balance, status: 'missing', differences: ['tool_missing'] })
    expect(JSON.stringify(result)).not.toContain(balance.toUpperCase())
    expect(compareOfficialCapabilities({ tools: [] }).outside_scope).toBe(0)
  })

  it('compares the official image fields without accepting local reference IDs as provider declarations', () => {
    const string = { type: 'string' }
    const provider = tool('generate_image', {
      scene: string, standardId: integer, prompt: string, scriptId: integer, storyboardId: integer, episodeId: integer,
      ratio: string, resolution: string, assetName: string, assetType: integer, imageUrls: { type: 'array' },
      quality: string, style: integer, genNum: integer,
    }, ['scene', 'standardId', 'prompt'])
    const result = compareOfficialCapabilities({ tools: [provider] })
    expect(result.changes.find(item => item.name === provider.name)).toMatchObject({ status: 'details_missing' })
    expect(result.drafts.some(item => item.name === provider.name)).toBe(false)
    expect(result.outside_scope).toBe(0)
    expect(result.counts.missing).toBe(23)
    provider.inputSchema.properties.referenceAssetMaterialIds = { type: 'array' }
    provider.inputSchema.required.push('scriptId')
    const changed = compareOfficialCapabilities({ tools: [provider] }).changes.find(item => item.name === provider.name)
    expect(changed?.differences).toEqual(['details_missing', 'field_added', 'required_changed'])
  })

  it('compares field names, types and unconditional requirements independently', () => {
    const schema = tool(quota, { userId: { type: 'number' }, [marker]: integer }).inputSchema
    expect(entry(quota, schema)).toEqual({
      name: quota, status: 'changed', differences: ['field_added', 'required_changed', 'type_changed'],
    })
    expect(entry(quota, tool(quota, {}, ['userId']).inputSchema)?.differences).toEqual(['field_missing'])
    expect(entry(quota, tool(quota, { userId: integer }).inputSchema)?.differences).toEqual(['required_changed'])
    expect(entry(quota, tool(quota, { userId: { type: 'string' } }, ['userId']).inputSchema)?.differences).toEqual(['type_changed'])
    expect(entry(balance, tool(balance, { [marker]: integer }).inputSchema)?.differences).toEqual(['field_added'])
  })

  it('ignores property order and optional prose without inferring conditional requirements', () => {
    const schema = tool('list_video_standards', {
      ratio: { type: 'string' }, pageNum: integer, standardId: integer, resolution: { type: 'string' },
      pageSize: integer, modelId: { type: 'string', description: marker },
    }).inputSchema
    expect(entry('list_video_standards', schema)?.status).toBe('matching_declaration')
    expect(entry(balance, { type: 'object', properties: {} })?.status).toBe('matching_declaration')
  })

  it('distinguishes an undeclared field set, type or nested shape from an explicitly empty object', () => {
    expect(entry(balance, { type: 'object' })?.status).toBe('details_missing')
    expect(entry(balance, { type: 'object', required: [marker] })?.differences).toEqual(['details_missing', 'required_changed'])
    expect(entry(quota, tool(quota, { userId: { description: 'integer' } }, ['userId']).inputSchema)?.status).toBe('details_missing')
    const update = tool('update_storyboard', {
      storyboardId: integer, scriptId: integer, sortOrder: integer, storyboardName: { type: 'string' },
      modelConfig: { type: 'object', description: marker },
    }, ['storyboardId'])
    expect(entry(update.name, update.inputSchema)?.status).toBe('details_missing')
    update.inputSchema.properties.modelConfig = { type: 'object', required: [marker] }
    expect(entry(update.name, update.inputSchema)?.differences).toEqual(['details_missing', 'nested_declaration'])
    update.inputSchema.properties.modelConfig = { type: 'object', properties: { [marker]: integer }, required: [marker] }
    expect(entry(update.name, update.inputSchema)).toEqual({ name: update.name, status: 'changed', differences: ['nested_declaration'] })
  })

  it('requires review when the provider starts declaring array elements, even if local drafts accept integers', () => {
    const schema = tool(video, { storyboardIds: { type: 'array', items: integer }, scriptId: integer }, ['storyboardIds']).inputSchema
    expect(entry(video, schema)).toEqual({ name: video, status: 'changed', differences: ['nested_declaration'] })
    schema.properties.storyboardIds = { type: 'array', items: { type: 'object', properties: { [marker]: integer } } }
    expect(entry(video, schema)?.differences).toEqual(['nested_declaration'])
  })

  it.each([
    { $ref: 'https://invalid.example/' + marker },
    { type: ['integer', 'null'] },
    { type: 'integer', oneOf: [{ const: marker }] },
    { type: 'integer', enum: [marker] },
    false,
  ])('does not interpret unsupported schema features as matching declarations %#', (field) => {
    const blocked = vi.fn(() => { throw new Error('Network access forbidden') })
    vi.stubGlobal('fetch', blocked)
    const result = entry(quota, tool(quota, { userId: field }, ['userId']).inputSchema)
    expect(result?.status).toBe('unsupported')
    expect(result?.differences).toContain('unsupported_schema')
    expect(blocked).not.toHaveBeenCalled()
  })

  it('returns independent snapshots without changing the catalogue', () => {
    const catalog = { tools: [tool(balance)] }
    const copy = structuredClone(catalog)
    const first = compareOfficialCapabilities(catalog)
    first.reads.length = 0
    expect(compareOfficialCapabilities(catalog).reads).toHaveLength(17)
    expect(catalog).toEqual(copy)
  })

  it.each([
    null, [], {}, { tools: {} }, { tools: [null] }, { tools: [tool(balance), tool(balance)] },
    { tools: [tool('bad name')] }, { tools: Array.from({ length: 257 }, (_, i) => tool('method_' + String(i))) },
    { tools: [{ name: balance, description: 3, inputSchema: { type: 'object' } }] },
    { tools: [{ name: balance }] }, { tools: [{ name: balance, inputSchema: { type: 'array' } }] },
    { tools: [{ name: balance, inputSchema: { type: 'object', properties: [] } }] },
    { tools: [tool(balance, { [marker]: null })] }, { tools: [tool(balance, {}, [marker, marker])] },
    { tools: [{ name: balance, inputSchema: { type: 'object', required: [3] } }] },
    { get tools() { throw new Error(marker) } },
  ])('rejects malformed and hostile catalogues with a fixed non-leaking failure %#', (catalog) => {
    let thrown: unknown
    try {
      compareOfficialCapabilities(catalog)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(HarnessError)
    expect(thrown).toMatchObject({ code: 'JUBIAN_MCP_PROTOCOL' })
    expect(thrown).not.toHaveProperty('cause')
    expect(String(thrown) + JSON.stringify(thrown)).not.toContain(marker)
  })

  it('bounds recursive provider declarations', () => {
    const schema = tool(video, { scriptId: integer }, ['storyboardIds']).inputSchema
    schema.properties.storyboardIds = { type: 'array', items: schema }
    expect(() => entry(video, schema)).toThrow(expect.objectContaining({ code: 'JUBIAN_MCP_PROTOCOL' }))
  })
})
