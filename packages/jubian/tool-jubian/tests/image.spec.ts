/**
 * The paid image route's pin, and the `jubianImage` namespace a Settings page
 * lists the pinnable rows over.
 *
 * The pin has two homes — the short-drama settings section a person edits, and
 * this row's own composition config — and the tests below fix which one wins and
 * what a malformed section does. The namespace read is driven against a stub
 * transport, because what it must prove is the request it makes, the rows it
 * offers, and the refusal it reports.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import type { JubianRequest, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { DRAMA_SETTINGS_NAMESPACE } from '../src/budget-settings.ts'
import { JubianImageRoutes, pinnedImageSelection } from '../src/image.ts'

/** The live account catalogue's shape: two `gpt-image-2` rows beside another model. */
const CATALOGUE = [
  { id: 66, modelId: 'gpt-image-2', platformId: 'KU_AI', unitPrice: 0.12, unit: '元/条' },
  { id: 35, modelId: 'doubao-seedream-4-0-250828', platformId: 'FANG_ZHOU', unitPrice: 0.116, unit: '元/张' },
  { id: 76, modelId: 'gpt-image-2', platformId: 'DUO_YUAN_TAN_SUO', unitPrice: 1.05, unit: '元/条' },
]

/**
 * A host context whose settings service resolves one short-drama section.
 * @param section - the section to resolve, or undefined for a namespace with no document.
 * @returns the context, with the settings service provided when a section was given.
 */
function host(section?: unknown): Context {
  const ctx = new Context()
  ctx.provide('settings', {
    describe: () => section === undefined ? [] : [{ ns: DRAMA_SETTINGS_NAMESPACE, value: section }],
  })
  return ctx
}

/** A host context without a settings service at all. */
function bare(): Context {
  return new Context()
}

describe('pinnedImageSelection', () => {
  it('pins nothing while neither the settings section nor the config names a row', () => {
    expect(pinnedImageSelection(bare(), {})).toEqual({})
    expect(pinnedImageSelection(host({}), {})).toEqual({})
  })

  it('reads the composition config when the settings page pins no row', () => {
    expect(pinnedImageSelection(bare(), { imageStandardId: 66 })).toEqual({ standardId: 66 })
    expect(pinnedImageSelection(bare(), { imagePlatformId: 'KU_AI' })).toEqual({ platformId: 'KU_AI' })
  })

  it('lets the settings page decide the whole selection once it pins a row', () => {
    expect(pinnedImageSelection(host({ imageStandardId: 76 }), { imageStandardId: 66 }))
      .toEqual({ standardId: 76 })
    // A composition platform beside the page's row would fail a call the person
    // had already decided, so it is dropped rather than merged.
    expect(pinnedImageSelection(host({ imageStandardId: 76 }), { imagePlatformId: 'KU_AI' }))
      .toEqual({ standardId: 76 })
  })

  it('treats anything but a positive integer in that section as no pin', () => {
    for (const section of ['drama', 66, null, { imageStandardId: 0 }, { imageStandardId: -1 },
      { imageStandardId: 3.5 }, { imageStandardId: '66' }]) {
      expect(pinnedImageSelection(host(section), { imageStandardId: 66 })).toEqual({ standardId: 66 })
    }
  })
})

describe('the jubianImage Remote namespace', () => {
  /**
   * Mount the namespace over a stub transport.
   * @param request - the transport call this test drives.
   * @param policy - the catalogue filters of the mounted deployment.
   * @returns the Host service under its Remote namespace.
   */
  async function boot(request: (options: { path: string }) => Promise<{ data: unknown }>,
    policy: Omit<ConstructorParameters<typeof JubianImageRoutes>[1], 'client'> = {}): Promise<JubianImageRoutes> {
    const ctx = new Context()
    class CatalogueClient extends JubianClient {
      override async request(options: JubianRequest): Promise<JubianResponse> {
        return { ...await request(options), transport: { http_status: 200, application_code: 200 },
          response_sha256: null, envelope_layout: 'object-data' }
      }
    }
    const client = new CatalogueClient({ credential: async () => 'fixture-token' })
    await ctx.plugin(JubianImageRoutes, { client, ...policy })
    return ctx.jubianImage
  }

  it('lists the gpt-image-2 rows with their own platforms and prices, and nothing else', async () => {
    const paths: string[] = []
    const routes = await boot(async (options) => {
      paths.push(options.path)
      return { data: CATALOGUE }
    })
    await expect(routes.routes()).resolves.toEqual({ candidates: [
      { standardId: 66, platformId: 'KU_AI', unitPrice: 0.12, unit: '元/条',
        price_check: 'priced', price_check_reason: '目录列出按张单价，可直接预留。' },
      { standardId: 76, platformId: 'DUO_YUAN_TAN_SUO', unitPrice: 1.05, unit: '元/条',
        price_check: 'priced', price_check_reason: '目录列出按张单价，可直接预留。' },
    ] })
    // The account's own image catalogue, read once, exactly as the paid call reads it.
    expect(paths).toEqual(['/model/charge/getSelectList?taskType=2'])
  })

  it('offers only the three permitted channels, retaining distinct model names', async () => {
    const routes = await boot(async () => ({ data: [...CATALOGUE,
      { id: 86, modelId: 'gpt-image-2.5-sunburst-c', platformId: 'KU_AI', unitPrice: 0.3, unit: '元/条' }] }),
    { allowedStandardIds: [76, 66, 86] })
    const result = await routes.routes()
    expect(result.candidates.map(row => row.standardId)).toEqual([66, 76, 86])
    expect(result.candidates[2]).toMatchObject({ modelId: 'gpt-image-2.5-sunburst-c' })
  })

  it('states which channels pass the paid-call gate and why', async () => {
    const routes = await boot(async () => ({ data: [
      { id: 66, modelId: 'gpt-image-2', platformId: 'KU_AI', unitPrice: 0.12, unit: '元/条' },
      { id: 76, modelId: 'gpt-image-2', platformId: 'DUO_YUAN_TAN_SUO', unitPrice: 180, unit: '元/百万 tokens' },
      { id: 86, modelId: 'gpt-image-2', platformId: 'FANG_ZHOU' },
    ] }), { allowedStandardIds: [66, 76, 86] })
    const result = await routes.routes()
    expect(result.candidates.map(row => [row.standardId, row.price_check, row.price_check_reason])).toEqual([
      [66, 'priced', '目录列出按张单价，可直接预留。'],
      [76, 'needs_an_explicit_estimate', '目录单价按用量计费，需按本次用量提供 estimated_cost_cny 与 estimate_basis。'],
      [86, 'unavailable', '目录未给出可用的按张单价；提交前须提供 estimated_cost_cny 与 estimate_basis，不能按 0 计。'],
    ])
  })

  it('reports an unreadable catalogue with the transport\'s own reason', async () => {
    const routes = await boot(async () => { throw new Error('Jubian credential is not configured') })
    await expect(routes.routes()).rejects.toMatchObject({
      code: 'jubian-image/catalogue-unreadable',
      details: {},
    })
    await expect(routes.routes()).rejects.toThrow('Jubian credential is not configured')
  })

  it('converts an untyped catalogue failure into the remote error response', async () => {
    const routes = await boot(async () => { throw 'catalogue offline' })
    await expect(routes.routes()).rejects.toMatchObject({ code: 'jubian-image/catalogue-unreadable',
      message: 'catalogue offline', details: {} })
  })
})

it('retains a permitted image route with absent optional price and unit as unknown values', async () => {
  const ctx = new Context()
  const client = new JubianClient({ credential: async () => 'fixture', fetch: async () => new Response(
    JSON.stringify({ code: 200, data: [{ id: 66, modelId: 'gpt-image-2', platformId: 'KU_AI' }] })) })
  try {
    const service = new JubianImageRoutes(ctx, { client, allowedStandardIds: [66] })
    expect(await service.routes()).toMatchObject({ candidates: [{ standardId: 66, unitPrice: null, unit: null }] })
  } finally { await ctx.fiber.dispose() }
})
