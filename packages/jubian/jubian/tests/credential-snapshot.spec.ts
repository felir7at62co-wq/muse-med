import { describe, expect, it, vi } from 'vitest'
import { JUBIAN_DEFAULT_BASE_URL, JubianClient } from '../src/client.ts'

describe('operation credential snapshots', () => {
  it('compares live and pinned credentials without a provider request', async () => {
    let credential = 'fixture-first-account'
    const fetch = vi.fn<typeof globalThis.fetch>()
    const client = new JubianClient({ credential: async () => credential, fetch })
    const pinned = await client.snapshotCredential()
    await expect(pinned.sharesCredentialWith(client)).resolves.toBe(true)
    credential = 'fixture-second-account'
    await expect(pinned.sharesCredentialWith(client)).resolves.toBe(false)
    await expect(pinned.sharesCredentialWith(new JubianClient({
      baseUrl: 'https://other.invalid', credential: async () => 'fixture-first-account', fetch,
    }))).resolves.toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fixes one normalized credential in a private closure while preserving the configured transport and origin', async () => {
    let token = ' first-account '
    const credential = vi.fn(async () => token), headers: unknown[] = [], urls: string[] = []
    const client = new JubianClient({ credential, baseUrl: 'http://127.0.0.1:31801/prod-api', fetch: async (input, init) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      headers.push(init?.headers)
      return new Response(JSON.stringify({ code: 200, data: null }))
    } })
    const snapshot = await client.snapshotCredential()
    token = 'second-account'
    await snapshot.request({ method: 'GET', path: '/getInfo' })
    await snapshot.request({ method: 'GET', path: '/aigc/script/list' })
    await client.request({ method: 'GET', path: '/getInfo' })
    expect(credential).toHaveBeenCalledTimes(2)
    expect(headers.slice(0, 2)).toEqual(expect.arrayContaining([
      expect.objectContaining({ Authorization: 'Bearer first-account' }),
      expect.objectContaining({ Authorization: 'Bearer first-account' }),
    ]))
    expect(headers[2]).toMatchObject({ Authorization: 'Bearer second-account' })
    expect(urls.every(url => url.startsWith('http://127.0.0.1:31801/prod-api/'))).toBe(true)
    expect(JSON.stringify(snapshot)).not.toMatch(/first-account|second-account/)
  })

  it('retains the original response byte limit', async () => {
    const client = new JubianClient({ credential: async () => 'private-token', maxResponseBytes: 8,
      fetch: async () => new Response(JSON.stringify({ code: 200, data: 'oversized' })) })
    await expect((await client.snapshotCredential()).request({ method: 'GET', path: '/getInfo' }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  })

  it('rejects unusable credentials before publishing a snapshot or making a network request', async () => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(new JubianClient({ credential: async () => '', fetch: fetcher }).snapshotCredential())
      .rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('official Jubian gateway credentials', () => {
  it.each([{}, { baseUrl: JUBIAN_DEFAULT_BASE_URL }])('reads the normalized credential at the official base URL %j',
    async (options) => {
      const fetcher = vi.fn<typeof fetch>()
      const client = new JubianClient({ ...options, credential: async () => " 'offline-fixture'; ", fetch: fetcher })
      await expect(client.readOfficialCredential()).resolves.toBe('offline-fixture')
      expect(fetcher).not.toHaveBeenCalled()
    })

  it.each(['https://custom.example.com/prod-api', JUBIAN_DEFAULT_BASE_URL + '/another-api'])(
    'leaves credentials unread at the custom base URL %s', async (baseUrl) => {
      const credential = vi.fn(async () => 'offline-fixture')
      const client = new JubianClient({ baseUrl, credential })
      await expect(client.readOfficialCredential()).resolves.toBeUndefined()
      expect(credential).not.toHaveBeenCalled()
    })

  it.each(['', 'internal space'])('rejects unusable credentials before gateway verification', async (token) => {
    const client = new JubianClient({ credential: async () => token })
    await expect(client.readOfficialCredential()).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' })
  })
})
