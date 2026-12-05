import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fixtureHistoryClient } from './fixtures/history-write-client.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadTosConfig, putObject, uploadAudioReferenceMethod, uploadReferenceMethod } from '../src/reference.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

const FRONTEND_HTML = '<html><script src="/static/js/app.abc123.js"></script></html>'
const APP_JS = 'var modules={{"6c3d":function(e,t,n){var o=(t.default,"AKIDEXAMPLE");'
  + 'var s="SECRETEXAMPLE";var r="cn-beijing";var u="jubian-aigc";'
  + 'var l="tos-cn-beijing.volces.com";return 1}},"6ea0":function(){return 1}}'

/** The ASCII bytes of a short tag, for building a container header in a fixture. */
function tag(text: string): number[] {
  return Array.from(text, character => character.charCodeAt(0))
}

/** A PNG header only: the reader is a header reader, so it needs no pixel data. */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set(tag('IHDR'), 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

interface Recorded {
  url: string
  method: string
  headers: Record<string, string>
  body: Uint8Array
}

/** One stubbed request, in the shape this transport is actually called with. */
interface StubRequest {
  method?: string
  headers?: Record<string, string>
  body?: unknown
}

/** A transport that serves the workbench bundle and records the object PUT. */
function transport(options: { status?: number; failBundle?: boolean; failScript?: boolean } = {}): {
  fetch: typeof fetch
  uploads: Recorded[]
  bundleLoads: number
} {
  const uploads: Recorded[] = []
  const state = { bundleLoads: 0 }
  const stub = async (url: string | URL, init?: StubRequest): Promise<Response> => {
    const target = url.toString()
    if (target === 'https://web.jubianai.net/') {
      state.bundleLoads += 1
      if (options.failBundle === true) return new Response('missing', { status: 500 })
      return new Response(FRONTEND_HTML, { status: 200 })
    }
    if (target.endsWith('/static/js/app.abc123.js')) {
      state.bundleLoads += 1
      if (options.failScript) return new Response('missing script', { status: 503 })
      return new Response(APP_JS, { status: 200 })
    }
    const body = init?.body
    uploads.push({ url: target, method: init?.method ?? 'GET', headers: { ...init?.headers },
      body: body instanceof Uint8Array ? body : new Uint8Array() })
    return new Response(null, { status: options.status ?? 200 })
  }
  return { fetch: stub as typeof fetch, uploads, get bundleLoads() { return state.bundleLoads } }
}

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'jubian-reference-')) })
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

/** A two-second mono 16-bit PCM WAV at 8 kHz. */
function twoSecondWave(): Buffer {
  const wave = Buffer.alloc(44 + 32000)
  wave.write('RIFF', 0); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8)
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22)
  wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(16000, 28)
  wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write('data', 36)
  wave.writeUInt32LE(32000, 40)
  return wave
}

async function file(name: string, bytes: Uint8Array): Promise<string> {
  const path = join(root, name)
  await writeFile(path, bytes)
  return path
}

describe('upload_reference', () => {
  it('refuses both raw TOS operations with the bound history policy before using their transport', async () => {
    vi.stubEnv('MUSE_JUBIAN_HISTORY_READ_ONLY', '1')
    const client = fixtureHistoryClient()
    vi.stubEnv('MUSE_JUBIAN_HISTORY_READ_ONLY', undefined)
    const fetch = vi.fn<typeof globalThis.fetch>()
    await expect(loadTosConfig(client, fetch)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    await expect(putObject(client, fetch, 'https://example.invalid/object', {}, new Uint8Array()))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([{}, { audio_path: '' }, { audio_path: ' ' }])('rejects an absent voice path before bundle reads: %j', async (args) => {
    const stub = transport()
    await expect(uploadAudioReferenceMethod(fixtureHistoryClient(), args, { fetch: stub.fetch })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(stub.bundleLoads).toBe(0)
  })

  it('uses the default transport for an aligned image and refuses an unreadable script', async () => {
    const path = await file('aligned.png', pngHeader(1024, 1024)), stub = transport()
    const global = vi.spyOn(globalThis, 'fetch').mockImplementation(stub.fetch)
    try {
      expect(await uploadReferenceMethod(fixtureHistoryClient(), { image_path: path })).toMatchObject({ reencoded: false })
      expect(stub.uploads).toHaveLength(1)
    } finally { global.mockRestore() }
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: transport({ failScript: true }).fetch }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  })

  it('contains frontend, response-body and object transport failures without uploading twice', async () => {
    const path = await file('aligned.png', pngHeader(1024, 1024))
    const rejected: typeof fetch = async () => { throw new Error('offline') }
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: rejected }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    const unreadable: typeof fetch = async () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error('body disconnected')) },
    }))
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: unreadable }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    const stub = transport(), requests: string[] = []
    const failingPut: typeof fetch = async (input, init) => {
      requests.push(init?.method ?? 'GET')
      if (init?.method === 'PUT') throw new Error('connection closed')
      return await stub.fetch(input, init)
    }
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: failingPut }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    expect(requests).toEqual(['GET', 'GET', 'PUT'])
    const cancellingPut: typeof fetch = async (input, init) => init?.method === 'PUT'
      ? new Response(new ReadableStream({ cancel() { throw new Error('cancel disconnected') } }), { status: 403 })
      : await stub.fetch(input, init)
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: cancellingPut }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  })

  it.each(['injected', 'default'])('uploads a measured short PCM voice file with %s transport and clock', async (mode) => {
    const stub = transport()
    const global = vi.spyOn(globalThis, 'fetch').mockImplementation(stub.fetch)
    const result = await uploadAudioReferenceMethod(fixtureHistoryClient(), { audio_path: await file('voice.wav', twoSecondWave()) },
      mode === 'injected' ? { fetch: stub.fetch, now: () => new Date('2026-09-20T10:11:12Z') } : {})
      .finally(() => { global.mockRestore() })
    expect(stub.uploads).toHaveLength(1)
    expect(stub.uploads[0]?.url).toContain('/prod/sys-material-video/')
    expect(result).toMatchObject({ materialType: 'audio', audioDuration: 2, duration_verified: true, paidRequests: 0 })
    expect(JSON.stringify(result)).not.toContain('SECRETEXAMPLE')
  })

  it('uploads an already aligned image byte for byte and returns the material item', async () => {
    const png = pngHeader(1680, 944)
    const path = await file('aligned.png', png)
    const stub = transport()
    let scaled = 0
    const result = await uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: stub.fetch,
      scaleImage: async () => { scaled += 1; return new Uint8Array() },
      now: () => new Date('2026-09-20T10:11:12Z') })
    expect(scaled).toBe(0)
    expect(stub.bundleLoads).toBe(2)
    expect(stub.uploads).toHaveLength(1)
    const upload = stub.uploads[0]!
    expect(upload.method).toBe('PUT')
    const expectedUrl = /^https:\/\/jubian-aigc\.tos-cn-beijing\.volces\.com\/prod\/sys-material-image\/2026\/09\/20\/[0-9a-f]{32}\.png$/u
    expect(upload.url).toMatch(expectedUrl)
    expect(upload.headers.Authorization)
      .toContain('TOS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20260920/cn-beijing/tos/request')
    expect(upload.body.length).toBe(png.byteLength)
    expect([...upload.body]).toEqual([...png])
    expect(result).toMatchObject({ materialUrl: upload.url, materialType: 'image', sortOrder: 1,
      width: 1680, height: 944, source_width: 1680, source_height: 944, reencoded: false, format: 'png',
      bytes: png.byteLength })
    expect(String(result.sha256)).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(JSON.stringify(result)).not.toContain('SECRETEXAMPLE')
  })

  it('re-encodes an unaligned image through the injected seam before uploading', async () => {
    const path = await file('odd.png', pngHeader(1675, 941))
    const stub = transport()
    const seen: { width: number; height: number }[] = []
    const scaled = new Uint8Array([1, 2, 3, 4])
    const result = await uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: stub.fetch,
      scaleImage: async (request) => {
        seen.push(request.target)
        expect(request).toMatchObject({ width: 1675, height: 941, format: 'png' })
        return scaled
      },
      now: () => new Date('2026-09-20T10:11:12Z') })
    expect(seen).toEqual([{ width: 1680, height: 944 }])
    expect(stub.uploads[0]?.body.length).toBe(scaled.byteLength)
    expect([...(stub.uploads[0]?.body ?? new Uint8Array())]).toEqual([...scaled])
    expect(result).toMatchObject({ width: 1680, height: 944, source_width: 1675, source_height: 941,
      reencoded: true, bytes: 4 })
  })

  it('refuses to upload an unaligned image when no re-encode is available, and names the target size', async () => {
    const path = await file('odd.png', pngHeader(1920, 1080))
    const stub = transport()
    const result = await uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: stub.fetch,
      scaleImage: async () => { throw new Error('ffmpeg is not installed') } })
    expect(result).toMatchObject({ uploaded: false, status: 'alignment_required', source_width: 1920,
      source_height: 1080, required_width: 1920, required_height: 1088 })
    expect(String(result.guidance)).toContain('scale=1920:1088')
    expect(stub.uploads).toHaveLength(0)
  })

  it.each([{}, { image_path: '' }, { image_path: ' ' }])('names an absent image path before any request: %j', async (args) => {
    const stub = transport()
    await expect(uploadReferenceMethod(fixtureHistoryClient(), args, { fetch: stub.fetch })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT', detail: 'upload_reference requires image_path',
    })
    expect(stub.uploads).toHaveLength(0)
    expect(stub.bundleLoads).toBe(0)
  })

  it.each(['absent', 'not-directory'])('reports a missing local image before any request: %s', async (kind) => {
    const stub = transport()
    const path = kind === 'absent' ? join(root, 'absent.png')
      : join(await file('parent.txt', new Uint8Array([1])), 'image.png')
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: stub.fetch })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      detail: 'image_path points to a missing local file; verify the previous step created the image at that path; no upload was attempted',
    })
    expect(stub.uploads).toHaveLength(0)
    expect(stub.bundleLoads).toBe(0)
  })

  it('reads relative image and voice paths from the Session working directory, full-width names included', async () => {
    const image = 'EP01｜角色｜林小满.png', voice = 'EP01｜林小满｜声线.wav'
    await mkdir(join(root, 'refs'))
    await writeFile(join(root, 'refs', image), pngHeader(1024, 1024))
    await writeFile(join(root, 'refs', voice), twoSecondWave())
    const stub = transport()
    expect(await uploadReferenceMethod(fixtureHistoryClient(), { image_path: `refs/${image}` }, { fetch: stub.fetch }, root))
      .toMatchObject({ reencoded: false })
    expect(await uploadReferenceMethod(fixtureHistoryClient(), { image_path: join(root, 'refs', image) }, { fetch: stub.fetch }))
      .toMatchObject({ reencoded: false })
    expect(await uploadAudioReferenceMethod(fixtureHistoryClient(), { audio_path: `refs/${voice}` }, { fetch: stub.fetch }, root))
      .toMatchObject({ materialType: 'audio', audioDuration: 2 })
    expect(stub.uploads).toHaveLength(3)
  })

  it('refuses a relative path without a Session directory and says a relative file was looked up there', async () => {
    const stub = transport()
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: 'refs/a.png' }, { fetch: stub.fetch }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: 'image_path is a relative path and this call has no Session '
        + 'working directory; give an absolute path; no upload was attempted' })
    await expect(uploadAudioReferenceMethod(fixtureHistoryClient(), { audio_path: 'voice.wav' }, { fetch: stub.fetch }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: 'audio_path is a relative path and this call has no Session '
        + 'working directory; give an absolute path; no upload was attempted' })
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: 'refs/absent.png' }, { fetch: stub.fetch }, root))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: 'image_path points to a missing local file in the Session '
        + 'working directory; verify the previous step created the image at that path; no upload was attempted' })
    vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
    await expect(uploadAudioReferenceMethod(fixtureHistoryClient(), { audio_path: 'voice.wav' }, { fetch: stub.fetch }, root))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: 'audio_path could not be read as a local file in the Session '
        + 'working directory; check the path and file permissions; no upload was attempted' })
    expect(stub.uploads).toHaveLength(0)
    expect(stub.bundleLoads).toBe(0)
  })

  it.each([
    Object.assign(new Error('private filesystem detail must not reach the model'), { code: 'EACCES' }),
    new Error('private filesystem detail must not reach the model'),
    'private filesystem detail must not reach the model',
  ])('contains local read failures without an upload or raw exception text: %j', async (failure) => {
    const stub = transport()
    vi.mocked(readFile).mockRejectedValueOnce(failure)
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: join(root, 'image.png') }, { fetch: stub.fetch }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT',
        detail: 'image_path could not be read as a local file; check the path and file permissions; no upload was attempted' })
    expect(stub.uploads).toHaveLength(0)
    expect(stub.bundleLoads).toBe(0)
  })

  it('refuses a non-image file before any request', async () => {
    const stub = transport()
    const text = await file('notes.txt', new TextEncoder().encode('not an image at all'))
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: text }, { fetch: stub.fetch })).rejects.toThrow()
    expect(stub.uploads).toHaveLength(0)
    expect(stub.bundleLoads).toBe(0)
  })

  it('fails closed when the bucket refuses the object or the bundle cannot be read', async () => {
    const path = await file('aligned.png', pngHeader(1024, 1024))
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: transport({ status: 403 }).fetch }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path }, { fetch: transport({ failBundle: true }).fetch }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  })

  it('fails closed when the bundle no longer carries the upload configuration', async () => {
    const path = await file('aligned.png', pngHeader(1024, 1024))
    const stub = async (url: string | URL): Promise<Response> =>
      new Response(url.toString().endsWith('.js') ? 'var modules={{"1":function(){}}}' : FRONTEND_HTML,
        { status: 200 })
    await expect(uploadReferenceMethod(fixtureHistoryClient(), { image_path: path },
      { fetch: stub as typeof fetch })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  })
})
