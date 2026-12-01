/** The download page's manifest names exact verified bytes, and the backfill refuses anything else. */
import { createHash } from 'node:crypto'
import { dump } from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { downloadManifest, downloadManifestFromBytes, readInstaller } from '../scripts/muse-download-manifest.mjs'

const version = '1.0.2'
const payload = Buffer.from('installer bytes')

function artifacts(name: string) {
  return [{ filename: name, key: `releases/${version}/mac-arm64/${name}`, size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') }]
}

describe('download manifest', () => {
  it('offers the DMG on Mac and the EXE on Windows with the verified digest', () => {
    const dmg = downloadManifest('mac-arm64', version, {
      files: [{ url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/mac-arm64/muse-med-${version}-mac-arm64.dmg`, size: payload.length, sha512: 'x' }],
      releaseDate: '2026-11-17T02:54:00.438Z',
    }, artifacts(`muse-med-${version}-mac-arm64.dmg`))
    expect(dmg).toEqual({ schemaVersion: 1, target: 'mac-arm64', version, releasedAt: '2026-11-17T02:54:00.438Z',
      name: `muse-med-${version}-mac-arm64.dmg`, size: payload.length,
      sha256: createHash('sha256').update(payload).digest('hex'),
      url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/mac-arm64/muse-med-${version}-mac-arm64.dmg` })
    const exe = downloadManifestFromBytes('win-x64', { version, releasedAt: null, name: `muse-med-${version}-win-x64.exe`,
      size: 695243081, sha256: 'a'.repeat(64), url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/win-x64/muse-med-${version}-win-x64.exe` })
    expect(exe).toMatchObject({ target: 'win-x64', releasedAt: null, size: 695243081 })
  })

  it('refuses a platform without the installer the page offers', () => {
    expect(() => downloadManifest('mac-arm64', version, {
      files: [{ url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/mac-arm64/muse-med-${version}-mac-arm64.zip`, size: 1, sha512: 'x' }],
    }, [])).toThrow('has no installer')
    expect(() => downloadManifest('win-x64', version, {
      files: [{ url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/win-x64/muse-med-${version}-win-x64.exe`, size: 2, sha512: 'x' }],
    }, artifacts('muse-med-1.0.2-win-x64.exe'))).toThrow('differs from the verified payload')
  })

  it('rejects malformed installer facts', () => {
    const good = { version, releasedAt: null, name: 'a.dmg', size: 1, sha256: 'a'.repeat(64), url: 'https://example.test/a.dmg' }
    expect(() => downloadManifestFromBytes('mac-arm64', { ...good, version: '1.0' })).toThrow('invalid version')
    expect(() => downloadManifestFromBytes('mac-arm64', { ...good, name: '../a.dmg' })).toThrow('invalid filename')
    expect(() => downloadManifestFromBytes('mac-arm64', { ...good, size: 0 })).toThrow('invalid size')
    expect(() => downloadManifestFromBytes('mac-arm64', { ...good, sha256: 'A'.repeat(64) })).toThrow('invalid digest')
    expect(() => downloadManifestFromBytes('mac-arm64', { ...good, url: 'http://example.test/a.dmg' })).toThrow('https')
  })
})

describe('backfilling from the public feed', () => {
  type Answer = (input: string | URL | Request) => Promise<Response>
  const request = (feed: object, bytes: Buffer, mutate?: (url: string) => Response): Answer => async (input) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (url.endsWith('.yml')) return new Response(dump(feed), { status: 200 })
    return mutate ? mutate(url) : new Response(new Uint8Array(bytes), { status: 200 })
  }

  const feed = () => ({
    version,
    releaseDate: '2026-11-17T02:54:00.438Z',
    files: [
      { url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/mac-arm64/muse-med-${version}-mac-arm64.zip`, size: 5, sha512: 'zip' },
      { url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/mac-arm64/muse-med-${version}-mac-arm64.dmg`, size: payload.length,
        sha512: createHash('sha512').update(payload).digest('base64') },
    ],
  })

  it('reads the DMG and records the SHA-256 of the bytes it downloaded', async () => {
    const facts = await readInstaller('mac-arm64', request(feed(), payload))
    expect(facts).toEqual({ version, releasedAt: '2026-11-17T02:54:00.438Z', name: `muse-med-${version}-mac-arm64.dmg`,
      size: payload.length, sha256: createHash('sha256').update(payload).digest('hex'),
      url: `https://muse.tos-cn-beijing.volces.com/releases/${version}/mac-arm64/muse-med-${version}-mac-arm64.dmg` })
  })

  it('refuses bytes that differ from the feed, or an installer outside its release directory', async () => {
    const tampered = { ...feed(), files: [feed().files[0]!, { ...feed().files[1]!, sha512: 'other' }] }
    await expect(readInstaller('mac-arm64', request(tampered, payload))).rejects.toThrow('differ from its feed')
    const elsewhere = { ...feed(), files: [feed().files[0]!, { ...feed().files[1]!, url: 'https://example.test/x.dmg' }] }
    await expect(readInstaller('mac-arm64', request(elsewhere, payload))).rejects.toThrow('not in its release directory')
    await expect(readInstaller('mac-arm64', request(feed(), payload, () => new Response('nope', { status: 500 }))))
      .rejects.toThrow('installer is unavailable')
  })
})
