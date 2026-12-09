import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import LlmRuntime, { ProviderRequestId } from '@deepseek-ai/dsh-llm'
import { AttachmentId, AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef, SaveImageAttachment, StoredImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseModels } from '../src/models.ts'
import { writeMuseSession } from '../src/session.ts'

const captured = vi.hoisted(() => ({ options: undefined as PiAiAdapterOptions | undefined, failureCode: undefined as string | undefined }))
vi.mock('@deepseek-ai/dsh-llm-pi-ai', async (original) => {
  const actual = await original<typeof import('@deepseek-ai/dsh-llm-pi-ai')>()
  return { ...actual, PiAiAdapter: class extends actual.PiAiAdapter {
    constructor(options: PiAiAdapterOptions) { super(options); captured.options = options }

    override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
      const prepared = await super.prepareCall(provider, model, signal)
      const code = captured.failureCode
      if (code === undefined) return prepared
      return { ...prepared, async *stream(): AsyncGenerator<StreamChunk> {
        yield { type: 'finish', reason: { kind: 'error', failure: { code, message: 'Private supplier diagnostic' } } }
      } }
    }
  } }
})
afterEach(() => { vi.unstubAllEnvs() })

it('keeps the account adapter outside provider credential storage and ambient authentication', async () => {
  const context = new Context()
  await context.plugin(LlmRuntime)
  const owner = new MuseModels(context, { baseUrl: 'https://muse.example', sessionFile: '/unused/account/session.json', requestTimeoutMs: 1000 })
  try {
    const options = captured.options
    if (!options) throw new Error('Adapter options were not supplied')
    vi.stubEnv('MUSE_AUTH_TEST_TOKEN', 'ambient-private-token')
    expect(await options.auth.credentials.read('provider')).toBeUndefined()
    expect(await options.auth.credentials.list()).toEqual([])
    await expect(options.auth.credentials.modify('provider', async () => undefined)).rejects.toThrow('managed by account login')
    await expect(options.auth.credentials.delete('provider')).resolves.toBeUndefined()
    expect(await options.auth.authContext.env('MUSE_AUTH_TEST_TOKEN')).toBeUndefined()
    expect(await options.auth.authContext.fileExists('/private/provider/credentials')).toBe(false)
  } finally { await owner.dispose(); await context.fiber.dispose() }
})

it('logs only safe structured facts for provider failures', async () => {
  const context = new Context()
  await context.plugin(LlmRuntime)
  const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => {})
  const owner = new MuseModels(context, { baseUrl: 'https://muse.example', sessionFile: '/unused/account/session.json', requestTimeoutMs: 1000 })
  try {
    const options = captured.options
    if (!options?.onProviderFailure) throw new Error('Provider failure observer was not supplied')
    options.onProviderFailure({
      provider: 'muse-cloud-zhipu-official',
      model: 'glm-5.3-flashx',
      code: 'RATE_LIMIT',
      status: 429,
      requestId: ProviderRequestId('request-429'),
    })
    expect(warn).toHaveBeenCalledWith(
      'Muse model request failed: provider="muse-cloud-zhipu-official" model="glm-5.3-flashx"'
      + ' code="RATE_LIMIT" status=429 requestId="request-429"',
    )
    options.onProviderFailure({ provider: 'muse-cloud-zhipu-official', model: 'glm-5.3-flashx', code: 'NETWORK' })
    expect(warn).toHaveBeenNthCalledWith(2,
      'Muse model request failed: provider="muse-cloud-zhipu-official" model="glm-5.3-flashx"'
      + ' code="NETWORK" status=unavailable requestId=null',
    )
    await owner.dispose()
    options.onProviderFailure({ provider: 'muse-cloud-zhipu-official', model: 'glm-5.3-flashx', code: 'NETWORK' })
    expect(warn).toHaveBeenCalledTimes(2)
  } finally { await owner.dispose(); await context.fiber.dispose() }
})

it('logs unavailable diagnostic fields and returns fixed text for an unclassified model failure', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-model-diagnostic-'))
  const sessionFile = join(directory, 'session.json')
  const baseUrl = 'https://muse.example'
  const context = new Context()
  await context.plugin(LlmRuntime)
  const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => {})
  const owner = new MuseModels(context, { baseUrl, sessionFile, requestTimeoutMs: 1000, fetcher: async () => Response.json({
    providers: [{ id: 'studio', name: 'Studio', models: [{ id: 'writer', name: 'Writer',
      contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoningEfforts: false }] }],
  }) })
  try {
    await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=fixture-login' })
    await owner.refresh()
    captured.failureCode = 'unclassified'
    const chunks = []
    for await (const chunk of context.llm.stream({ provider: 'muse-cloud-studio', model: 'writer', messages: [] })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'UNKNOWN' } } })
    expect(JSON.stringify(chunks)).not.toContain('Private supplier diagnostic')
    expect(warn).toHaveBeenCalledWith('Muse model failure reported as UNKNOWN: provider="muse-cloud-studio" model="writer"'
      + ' source=finish errorClass=null code=null message=null')
  } finally {
    captured.failureCode = undefined
    warn.mockRestore()
    await owner.dispose()
    await context.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

it('resolves attachments mounted after the account adapter and exposes no execution path mapping', async () => {
  const context = new Context()
  await context.plugin(LlmRuntime)
  const owner = new MuseModels(context, { baseUrl: 'https://muse.example', sessionFile: '/unused/account/session.json', requestTimeoutMs: 1000 })
  const ref: ImageAttachmentRef = { attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
  class Images extends AttachmentStore {
    readonly imageLimits = { maxImageBytes: 1, maxImagesPerMessage: 1, maxMessageImageBytes: 1,
      maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] as const }
    validateImage(_input: SaveImageAttachment) { return Promise.resolve() }
    saveImage(_input: SaveImageAttachment) { return Promise.resolve(ref) }
    readImage(_ref: ImageAttachmentRef): Promise<StoredImageAttachment> { return Promise.resolve({ ref, data: Uint8Array.of(1) }) }
    override imageHostPath(_ref: ImageAttachmentRef) { return '/private/images/object' }
  }
  try {
    const options = captured.options
    if (!options) throw new Error('Adapter options were not supplied')
    expect(options.resolveAttachments?.()).toBeUndefined()
    await context.plugin(Images)
    const images = options.resolveAttachments?.()
    expect(images).toBeInstanceOf(Images)
    if (!images) throw new Error('Late-mounted attachment provider was not found')
    expect(options.resolveImageAccess?.(images, ref)).toBeUndefined()
  } finally { await owner.dispose(); await context.fiber.dispose() }
})
