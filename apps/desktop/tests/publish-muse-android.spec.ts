/** The Android publish writes the APK and the download page's manifest, and only for a release-signed APK of that version. */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ANDROID_FEED_KEY, androidPublishPlan, certificateDigests, versionNameOf } from '../scripts/publish-muse-android.mjs'

const sha256 = 'c'.repeat(64)

describe('Muse Android publish', () => {
  it('names the APK by version and writes the manifest the download page reads', () => {
    const plan = androidPublishPlan({ version: '0.2.0', releasedAt: '2026-12-02T06:00:00Z', size: 87_645_894, sha256 })
    expect(plan.apk).toEqual({ key: 'releases/android/0.2.0/Muse-0.2.0.apk', size: 87_645_894, sha256, contentType: 'application/vnd.android.package-archive' })
    expect(plan.feed.key).toBe(ANDROID_FEED_KEY)
    expect(ANDROID_FEED_KEY).toBe('releases/feeds/android/download.json')
    expect(JSON.parse(plan.feed.contents)).toEqual({
      schemaVersion: 1, target: 'android', version: '0.2.0', releasedAt: '2026-12-02T06:00:00.000Z', name: 'Muse-0.2.0.apk', size: 87_645_894, sha256,
      url: 'https://muse.tos-cn-beijing.volces.com/releases/android/0.2.0/Muse-0.2.0.apk',
    })
    expect(plan.feed.sha256).toBe(createHash('sha256').update(plan.feed.contents).digest('hex'))
  })

  it('refuses a pre-release or malformed version and a bad release time', () => {
    expect(() => androidPublishPlan({ version: '0.2.0-test', releasedAt: '2026-12-02T06:00:00Z', size: 1, sha256 })).toThrow(/plain release version/u)
    expect(() => androidPublishPlan({ version: '0.2', releasedAt: '2026-12-02T06:00:00Z', size: 1, sha256 })).toThrow(/plain release version/u)
    expect(() => androidPublishPlan({ version: '0.2.0', releasedAt: 'soon', size: 1, sha256 })).toThrow(/release time/u)
    expect(() => androidPublishPlan({ version: '0.2.0', releasedAt: '2026-12-02T06:00:00Z', size: 0, sha256 })).toThrow(/size/u)
  })

  it('reads the signing certificate and the version name from the Android build tools', () => {
    const digest = 'AB:'.repeat(31) + 'AB'
    expect(certificateDigests(`Signer #1 certificate DN: CN=Muse\nSigner #1 certificate SHA-256 digest: ${digest}\nSigner #1 certificate SHA-1 digest: 00\n`))
      .toEqual(['ab'.repeat(32)])
    expect(certificateDigests(`Signer #1 certificate SHA-256 digest: ${'f'.repeat(64)}\nSigner #2 certificate SHA-256 digest: ${'e'.repeat(64)}\n`)).toHaveLength(2)
    // apksigner 37 prints one line per scheme; the same key named twice is still one signer.
    const v3 = `V3.0 Signer: certificate SHA-256 digest: ${'fa'.repeat(32)}\nV3.0 Signer: certificate SHA-1 digest: 5e8f\n`
    expect(certificateDigests(v3 + v3.replace('V3.0', 'V2'))).toEqual(['fa'.repeat(32)])
    expect(versionNameOf("package: name='cn.aigcpipeline.muse' versionCode='200099' versionName='0.2.0' platformBuildVersionName='16'")).toBe('0.2.0')
    expect(versionNameOf('nothing')).toBeNull()
  })
})
