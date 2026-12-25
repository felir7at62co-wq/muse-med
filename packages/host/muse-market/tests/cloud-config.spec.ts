/** Cloud transfer budgets and deployment-specific catalog settings. */
import { expect, it } from 'vitest'
import MuseMarketCloud from '../src/cloud.ts'

it('allows a two-minute full-body transfer by default and preserves a shorter explicit budget', () => {
  const baseUrl = 'https://muse.example'
  expect(MuseMarketCloud.Config({ baseUrl })).toMatchObject({ requestTimeoutMs: 120_000 })
  expect(MuseMarketCloud.Config({ baseUrl, requestTimeoutMs: 30_000 })).toMatchObject({ requestTimeoutMs: 30_000 })
  expect(() => MuseMarketCloud.Config({ baseUrl, requestTimeoutMs: 120_001 })).toThrow()
})

it('enables the original catalog by default and accepts an explicit boolean override', () => {
  const baseUrl = 'https://muse.example'
  expect(MuseMarketCloud.Config({ baseUrl }).legacyCatalogEnabled).toBe(true)
  expect(MuseMarketCloud.Config({ baseUrl, legacyCatalogEnabled: false }).legacyCatalogEnabled).toBe(false)
  const malformed: Record<string, unknown> = { legacyCatalogEnabled: 'invalid' }
  expect(() => MuseMarketCloud.Config({ baseUrl, ...malformed })).toThrow()
})
