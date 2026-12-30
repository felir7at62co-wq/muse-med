/**
 * The `jubianToken` Remote namespace over the real credential seam: one fixed
 * reference, a one-directional value, and a status answer that never carries
 * the token back.
 */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { JubianToken } from '../src/token.ts'

const REF = credentialRef('JUBIANAI_ADMIN_TOKEN')

/**
 * Boot the service over the in-memory credential provider.
 * @param seed - values the provider starts with, keyed by reference name.
 * @returns the context and a reader for the stored value the seam resolves.
 */
async function boot(seed: Record<string, string> = {}): Promise<{
  ctx: Context
  stored: () => Promise<string | undefined>
}> {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials, seed)
  await ctx.plugin(JubianToken)
  return { ctx, stored: async () => (await ctx.credentials.resolve(REF))?.value }
}

describe('the jubianToken Remote namespace', () => {
  it('reports an unconfigured reference without a source', async () => {
    const { ctx } = await boot()
    expect(ctx.jubianToken).toBeDefined()
    await expect(ctx.jubianToken.describe()).resolves.toEqual({ configured: false, writable: true })
  })

  it('reports the configured reference and the source supplying it', async () => {
    const { ctx } = await boot({ JUBIANAI_ADMIN_TOKEN: 'seeded' })
    await expect(ctx.jubianToken.describe()).resolves.toEqual({
      configured: true,
      source: 'memory',
      writable: true,
    })
  })

  it('stores the value under the fixed reference and answers with the post-write status', async () => {
    const { ctx, stored } = await boot()
    await expect(ctx.jubianToken.set('eyJhbGci.payload.sig')).resolves.toEqual({
      configured: true,
      source: 'memory',
      writable: true,
    })
    expect(await stored()).toBe('eyJhbGci.payload.sig')
  })

  it('clears the stored value and reports the reference unconfigured again', async () => {
    const { ctx, stored } = await boot({ JUBIANAI_ADMIN_TOKEN: 'seeded' })
    await expect(ctx.jubianToken.unset()).resolves.toEqual({ configured: false, writable: true })
    expect(await stored()).toBeUndefined()
    // Removing an absent reference is a no-op, not a failure.
    await expect(ctx.jubianToken.unset()).resolves.toEqual({ configured: false, writable: true })
  })

  it('refuses an empty value and names the operation that clears the reference instead', async () => {
    const { ctx, stored } = await boot({ JUBIANAI_ADMIN_TOKEN: 'seeded' })
    for (const empty of ['', '   ']) {
      await expect(ctx.jubianToken.set(empty)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    }
    expect(await stored()).toBe('seeded')
  })

  it('preserves the standalone refusal code and reference without forwarding provider messages or causes', async () => {
    const ctx = new Context()
    const privateText = 'fixture-provider-secret'
    ctx.provide('credentials', {
      describe: async () => { throw new Error(privateText) },
      set: async () => { throw new Error('refused ' + privateText, { cause: privateText }) },
      unset: async () => { throw privateText },
    })
    await ctx.plugin(JubianToken)

    for (const call of [(): Promise<unknown> => ctx.jubianToken.describe(), () => ctx.jubianToken.set(privateText),
      (): Promise<unknown> => ctx.jubianToken.unset()]) {
      const outcome = call()
      await expect(outcome).rejects.toMatchObject({
        code: 'jubian-token/rejected',
        details: { ref: 'JUBIANAI_ADMIN_TOKEN' },
      })
      await expect(outcome).rejects.not.toThrow(privateText)
      await expect(outcome).rejects.not.toHaveProperty('cause')
    }
  })

  it('retires direct credentials on Desktop even without an explicit official setting', async () => {
    vi.stubEnv('MUSE_DESKTOP_HOST', '1')
    try {
      const { ctx, stored } = await boot({ JUBIANAI_ADMIN_TOKEN: 'old-reference' })
      await expect(ctx.jubianToken.describe()).rejects.toMatchObject({ code: 'jubian-token/retired' })
      await expect(ctx.jubianToken.set('replacement')).rejects.toMatchObject({ code: 'jubian-token/retired' })
      await expect(ctx.jubianToken.unset()).rejects.toMatchObject({ code: 'jubian-token/retired' })
      await expect(stored()).resolves.toBe('old-reference')
      await ctx.fiber.dispose()
    } finally { vi.unstubAllEnvs() }
  })

  it('answers with the projected fields even when the provider widens its reply', async () => {
    const ctx = new Context()
    ctx.provide('credentials', {
      describe: async () => ({ configured: true, source: 'env', writable: false, value: 'leaked' }),
      set: async () => {},
      unset: async () => {},
    })
    await ctx.plugin(JubianToken)
    await expect(ctx.jubianToken.describe()).resolves.toEqual({
      configured: true,
      source: 'env',
      writable: false,
    })
  })
})
