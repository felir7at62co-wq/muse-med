/** The Android publish writes the APK and the download page's manifest, and only for a release-signed APK of that version. */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ANDROID_FEED_KEY, androidPublishPlan, apkGatewayOf, apkIdentityOf, certificateDigests } from '../scripts/publish-muse-android.mjs'

const sha256 = 'c'.repeat(64)
const productionGateway = 'https://muse.aigc-pipeline.cn'
const releaseTime = '2026-12-02T06:00:00Z'
const publisher = fileURLToPath(new URL('../scripts/publish-muse-android.mjs', import.meta.url))
const preload = fileURLToPath(new URL('./fixtures/android-publish.mjs', import.meta.url))

function publisherFixture(home: string) {
  const sdk = join(home, 'sdk'), objects = join(home, 'objects'), apk = join(home, 'candidate.apk')
  mkdirSync(join(sdk, 'build-tools', '37.0.0'), { recursive: true })
  const read = (key: string) => readFileSync(join(objects, key), 'utf8')
  return {
    read,
    has: (key: string) => existsSync(join(objects, key)),
    original: () => readFileSync(apk, 'utf8'),
    run(version: string, code: number, { dry = false, gateway = productionGateway, packageName = 'cn.aigcpipeline.muse',
      replacement = '', advancedFeed = '', contents = 'verified bytes', releasedAt = releaseTime } = {}) {
      writeFileSync(apk, contents)
      const cert = 'a'.repeat(64)
      const env = {
        ANDROID_HOME: sdk, JAVA_HOME: home,
        MUSE_TOS_BUCKET: 'muse', MUSE_TOS_REGION: 'cn-beijing', MUSE_TOS_S3_ENDPOINT: 'https://tos-s3-cn-beijing.volces.com',
        MUSE_TOS_PUBLIC_BASE_URL: 'https://muse.tos-cn-beijing.volces.com', MUSE_TOS_PREFIX: 'releases',
        VOLCENGINE_ACCESS_KEY_ID: 'fixture', VOLCENGINE_SECRET_ACCESS_KEY: 'fixture',
        ANDROID_FIXTURE: JSON.stringify({ objects, apk, packageName, version, code, gateway, cert, replacement, advancedFeed }),
      }
      const result = spawnSync(process.execPath, ['--import', preload, publisher, '--apk', apk, '--version', version,
        '--cert-sha256', cert, '--released-at', releasedAt, ...(dry ? ['--dry-run'] : [])], { env, encoding: 'utf8', timeout: 10_000 })
      if (result.error) throw result.error
      return result
    },
  }
}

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

  it('reads the signer, identity and gateway reported by the Android build tools', () => {
    const digest = 'AB:'.repeat(31) + 'AB'
    expect(certificateDigests(`Signer #1 certificate DN: CN=Muse\nSigner #1 certificate SHA-256 digest: ${digest}\nSigner #1 certificate SHA-1 digest: 00\n`))
      .toEqual(['ab'.repeat(32)])
    expect(certificateDigests(`Signer #1 certificate SHA-256 digest: ${'f'.repeat(64)}\nSigner #2 certificate SHA-256 digest: ${'e'.repeat(64)}\n`)).toHaveLength(2)
    // apksigner 37 prints one line per scheme; the same key named twice is still one signer.
    const v3 = `V3.0 Signer: certificate SHA-256 digest: ${'fa'.repeat(32)}\nV3.0 Signer: certificate SHA-1 digest: 5e8f\n`
    expect(certificateDigests(v3 + v3.replace('V3.0', 'V2'))).toEqual(['fa'.repeat(32)])
    expect(apkIdentityOf("package: name='cn.aigcpipeline.muse' versionCode='200099' versionName='0.2.0' platformBuildVersionName='16'"))
      .toEqual({ applicationId: 'cn.aigcpipeline.muse', versionCode: 200099, versionName: '0.2.0' })
    expect(apkIdentityOf('nothing')).toBeNull()
    const metadata = `      E: meta-data (line=1)\n        A: android:name(0x01010003)="cn.aigcpipeline.muse.GATEWAY_ORIGIN"\n        A: android:value(0x01010024)="${productionGateway}"\n`
    const app = '  E: manifest\n    E: application\n'
    expect(apkGatewayOf(app + metadata)).toBe(productionGateway)
    expect(apkGatewayOf(app + metadata + metadata)).toBeNull()
    expect(apkGatewayOf(app + '      E: receiver\n' + metadata.replace(/^/gmu, '  '))).toBeNull()
  })

  it('refuses other gateways, missing signed metadata, and the wrong package or version code before it uploads', () => {
    const home = mkdtempSync(join(tmpdir(), 'muse-android-identity-'))
    try {
      const fixture = publisherFixture(home)
      for (const [code, options, message] of [
        [200099, { gateway: 'http://localhost:3122' }, 'company gateway'],
        [200099, { gateway: '' }, 'company gateway'],
        [200099, { packageName: 'fixture.other' }, 'different application ID'],
        [1, {}, 'version name or code'],
      ] as const) {
        const result = fixture.run('0.2.0', code, { ...options, dry: true })
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(message)
      }
      expect(fixture.run('0.2.0', 200099, { dry: true }).stdout).toContain('"stage":"validated"')
      expect(fixture.has(ANDROID_FEED_KEY)).toBe(false)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('publishes the checked copy, preserves the same release receipt, and rejects a stale release or writer', () => {
    const home = mkdtempSync(join(tmpdir(), 'muse-android-feed-'))
    try {
      const fixture = publisherFixture(home)
      const first = fixture.run('0.2.0', 200099, { replacement: 'source path changed' })
      expect(first.status, first.stderr).toBe(0)
      expect(fixture.original()).toBe('source path changed')
      expect(fixture.read('releases/android/0.2.0/Muse-0.2.0.apk')).toBe('verified bytes')
      const original = fixture.read(ANDROID_FEED_KEY)
      const manifest: unknown = JSON.parse(original)
      expect(manifest).toMatchObject({ sha256: createHash('sha256').update('verified bytes').digest('hex') })
      expect(fixture.run('0.2.0', 200099, { releasedAt: '2026-12-03T06:00:00Z' }).status).toBe(0)
      expect(fixture.read(ANDROID_FEED_KEY)).toBe(original)
      const next = fixture.run('0.2.1', 200199)
      expect(next.status, next.stderr).toBe(0)
      const latest = fixture.read(ANDROID_FEED_KEY)
      const stale = fixture.run('0.2.0', 200099)
      expect(stale.status).toBe(1)
      expect(stale.stderr).toContain('a newer version is already on the download page')
      expect(fixture.read(ANDROID_FEED_KEY)).toBe(latest)
      const concurrent = androidPublishPlan({ version: '0.2.3', releasedAt: releaseTime, size: 9, sha256 }).feed.contents
      const race = fixture.run('0.2.2', 200299, { advancedFeed: concurrent })
      expect(race.status).toBe(1)
      expect(race.stderr).toContain('the download feed changed')
      expect(fixture.read(ANDROID_FEED_KEY)).toBe(concurrent)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
