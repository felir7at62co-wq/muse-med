/** The page trusts only well-formed release entries, and it names the visitor's platform without guessing wildly. */
import { describe, expect, it } from 'vitest'
import { architectureOf, fetchFeed, formatBytes, formatDay, featuredTarget, isPhone, readFeed, readRelease, targetName, visitorOf } from '../src/manifest'

const sha256 = 'a'.repeat(64)
const url = 'https://muse.tos-cn-beijing.volces.com/releases/1.3.3/win-x64/muse-med-1.3.3-win-x64.exe'
const win = { schemaVersion: 1, target: 'win-x64', version: '1.3.3', releasedAt: '2026-11-25T10:03:26.746Z', name: 'muse-med-1.3.3-win-x64.exe', size: 695243081, sha256, url }
const mac = { ...win, target: 'mac-arm64', name: 'muse-med-1.3.0-mac-arm64.dmg', url: url.replace('win-x64', 'mac-arm64') }

describe('release entries', () => {
  it('accepts a published entry and rejects every malformed field', () => {
    expect(readRelease('win-x64', win)).toMatchObject({ version: '1.3.3', size: 695243081 })
    expect(readRelease('win-x64', { ...win, target: 'mac-arm64' })).toBeNull()
    expect(readRelease('win-x64', { ...win, version: '1.3' })).toBeNull()
    expect(readRelease('win-x64', { ...win, name: '../x.exe' })).toBeNull()
    expect(readRelease('win-x64', { ...win, size: 0 })).toBeNull()
    expect(readRelease('win-x64', { ...win, size: 1.5 })).toBeNull()
    expect(readRelease('win-x64', { ...win, sha256: 'A'.repeat(64) })).toBeNull()
    expect(readRelease('win-x64', { ...win, url: 'http://example.test/x.exe' })).toBeNull()
    expect(readRelease('win-x64', { ...win, releasedAt: 'not a date' })).toBeNull()
    expect(readRelease('win-x64', { ...win, releasedAt: null })).toMatchObject({ releasedAt: null })
    expect(readRelease('win-x64', null)).toBeNull()
  })

  it('keeps whichever platforms the console could answer with', () => {
    expect(readFeed({ releases: { 'win-x64': win, 'mac-arm64': null }, stale: true, readAt: '2026-11-29T00:00:00.000Z' }))
      .toMatchObject({ stale: true, readAt: '2026-11-29T00:00:00.000Z' })
    expect(readFeed({ releases: { 'win-x64': win } })?.releases).toHaveLength(1)
    expect(readFeed({ releases: {} })).toEqual({ releases: [], stale: false, readAt: null })
    const android = { ...win, target: 'android', version: '0.2.0', name: 'Muse-0.2.0.apk', url: 'https://muse.tos-cn-beijing.volces.com/releases/android/0.2.0/Muse-0.2.0.apk' }
    expect(readFeed({ releases: { 'win-x64': win, android } })?.releases.map(release => release.target)).toEqual(['win-x64', 'android'])
    expect(readFeed({})).toBeNull()
  })
})

describe('the visitor machine', () => {
  it('recognises Windows, Apple-silicon Macs, Intel Macs, Android phones, iOS devices and everything else', () => {
    expect(visitorOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')).toBe('win-x64')
    expect(visitorOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')).toBe('mac-arm64')
    expect(visitorOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 'x86')).toBe('mac-intel')
    expect(visitorOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'iPhone')).toBe('ios')
    expect(visitorOf('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36', 'Linux armv81')).toBe('android')
    expect(visitorOf('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64')).toBe('other')
    expect(featuredTarget('win-x64')).toBe('win-x64')
    expect(featuredTarget('mac-intel')).toBe('mac-arm64')
    expect(featuredTarget('other')).toBeNull()
    expect(featuredTarget('ios')).toBeNull()
    expect([isPhone('android'), isPhone('ios'), isPhone('win-x64'), isPhone('mac-arm64'), isPhone('other')]).toEqual([true, true, false, false, false])
    expect(featuredTarget('android')).toBe('android')
    expect(targetName('mac-arm64')).toBe('Mac')
    expect(targetName('win-x64')).toBe('Windows')
    expect(targetName('android')).toBe('安卓')
    expect(targetName('android', 'en')).toBe('Android')
    expect(targetName('win-x64', 'en')).toBe('Windows')
  })
})

describe('asking for the architecture', () => {
  it('returns what the browser reports, and nothing when it cannot or will not say', async () => {
    expect(await architectureOf({ getHighEntropyValues: async () => ({ architecture: 'x86' }) })).toBe('x86')
    expect(await architectureOf({ getHighEntropyValues: async () => ({}) })).toBeUndefined()
    expect(await architectureOf({ getHighEntropyValues: async () => { throw new Error('refused') } })).toBeUndefined()
    expect(await architectureOf(undefined)).toBeUndefined()
    expect(await architectureOf({})).toBeUndefined()
  })
})

describe('formatting and fetching', () => {
  it('formats bytes in MB and days in Beijing time', () => {
    expect(formatBytes(695243081)).toBe('695.2 MB')
    expect(formatDay('2026-11-25T10:03:26.746Z')).toBe('2026-11-25')
    expect(formatDay('2026-11-25T20:00:00.000Z')).toBe('2026-11-26')
    expect(formatDay(null)).toBeNull()
    expect(formatDay('nope')).toBeNull()
  })

  it('reads the console answer and treats an error or malformed body as no data', async () => {
    const answer = (body: string, status: number): typeof fetch => async () => new Response(body, { status })
    expect((await fetchFeed('data.json', answer(JSON.stringify({ releases: { 'win-x64': win, 'mac-arm64': mac }, stale: false }), 200)))?.releases).toHaveLength(2)
    expect(await fetchFeed('data.json', answer('no', 503))).toBeNull()
    await expect(fetchFeed('data.json', answer('{', 200))).rejects.toThrow()
  })
})
