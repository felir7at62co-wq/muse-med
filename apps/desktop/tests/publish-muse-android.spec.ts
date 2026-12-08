/**
 * The Android publish archives the APK on TOS, copies it to the gateway's download folder and writes the
 * manifest the download page and the app read, only for a release-signed APK of that version.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ANDROID_DOWNLOAD_ROOT, ANDROID_FEED_KEY, androidPublishPlan, apkGatewayOf, apkIdentityOf, certificateDigests, gatewayInstallCommand } from '../scripts/publish-muse-android.mjs'

const sha256 = 'c'.repeat(64)
const productionGateway = 'https://muse.aigc-pipeline.cn'
const releaseTime = '2026-12-02T06:00:00Z'
const publisher = fileURLToPath(new URL('../scripts/publish-muse-android.mjs', import.meta.url))
const preload = new URL('./fixtures/android-publish.mjs', import.meta.url).href
const fixtureBash = process.platform === 'win32'
  ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..', 'bin', 'bash.exe')
  : '/bin/bash'

function publisherFixture(home: string) {
  const sdk = join(home, 'sdk'), objects = join(home, 'objects'), server = join(home, 'server'), apk = join(home, 'candidate.apk')
  mkdirSync(join(sdk, 'build-tools', '37.0.0'), { recursive: true })
  mkdirSync(server)
  const read = (key: string) => readFileSync(join(objects, key), 'utf8')
  return {
    read,
    has: (key: string) => existsSync(join(objects, key)),
    served: (path: string) => readFileSync(join(server, path), 'utf8'),
    serve: (path: string, contents: string) => { mkdirSync(join(server, path, '..'), { recursive: true }); writeFileSync(join(server, path), contents) },
    original: () => readFileSync(apk, 'utf8'),
    run(version: string, code: number, { dry = false, gateway = productionGateway, packageName = 'cn.aigcpipeline.muse',
      replacement = '', advancedFeed = '', contents = 'verified bytes', releasedAt = releaseTime, masterDown = false,
      serverAddress = 'env', previousCert = undefined as string | undefined, previousCode = undefined as number | undefined,
      previousPackage = undefined as string | undefined } = {}) {
      writeFileSync(apk, contents)
      const cert = 'a'.repeat(64)
      const serverEnv = join(home, 'server.env')
      writeFileSync(serverEnv, serverAddress === 'file' ? 'MUSE_SERVER_HOST=203.0.113.7\n' : '')
      const env = {
        ...(serverAddress === 'env' ? { MUSE_SERVER_HOST: '203.0.113.7' } : { MUSE_SERVER_ENV: serverEnv }),
        ANDROID_HOME: sdk, JAVA_HOME: home,
        SystemRoot: process.env.SystemRoot, MUSE_ANDROID_FIXTURE_BASH: fixtureBash,
        MUSE_TOS_BUCKET: 'muse', MUSE_TOS_REGION: 'cn-beijing', MUSE_TOS_S3_ENDPOINT: 'https://tos-s3-cn-beijing.volces.com',
        MUSE_TOS_PUBLIC_BASE_URL: 'https://muse.tos-cn-beijing.volces.com', MUSE_TOS_PREFIX: 'releases',
        VOLCENGINE_ACCESS_KEY_ID: 'fixture', VOLCENGINE_SECRET_ACCESS_KEY: 'fixture',
        ANDROID_FIXTURE: JSON.stringify({
          objects, server, apk, packageName, version, code, gateway, cert, replacement, advancedFeed, masterDown,
          previousCert, previousCode, previousPackage,
        }),
      }
      const result = spawnSync(process.execPath, ['--import', preload, publisher, '--apk', apk, '--version', version,
        '--cert-sha256', cert, '--released-at', releasedAt, ...(dry ? ['--dry-run'] : [])], { env, encoding: 'utf8', timeout: 10_000 })
      if (result.error) throw result.error
      return result
    },
    restore(saved: string) {
      const file = join(home, 'saved-download.json')
      writeFileSync(file, saved)
      const env = {
        SystemRoot: process.env.SystemRoot, MUSE_ANDROID_FIXTURE_BASH: fixtureBash,
        MUSE_SERVER_HOST: '203.0.113.7',
        MUSE_TOS_BUCKET: 'muse', MUSE_TOS_REGION: 'cn-beijing', MUSE_TOS_S3_ENDPOINT: 'https://tos-s3-cn-beijing.volces.com',
        MUSE_TOS_PUBLIC_BASE_URL: 'https://muse.tos-cn-beijing.volces.com', MUSE_TOS_PREFIX: 'releases',
        VOLCENGINE_ACCESS_KEY_ID: 'fixture', VOLCENGINE_SECRET_ACCESS_KEY: 'fixture',
        ANDROID_FIXTURE: JSON.stringify({ objects, server, apk }),
      }
      const result = spawnSync(process.execPath, ['--import', preload, publisher, '--restore-feed', file], { env, encoding: 'utf8', timeout: 10_000 })
      if (result.error) throw result.error
      return result
    },
  }
}

describe('Muse Android publish', () => {
  it('names the APK by version and writes a manifest whose address downloads from the gateway', () => {
    const plan = androidPublishPlan({ version: '0.2.0', releasedAt: '2026-12-02T06:00:00Z', size: 87_645_894, sha256 })
    expect(plan.apk).toEqual({ key: 'releases/android/0.2.0/Muse-0.2.0.apk', size: 87_645_894, sha256, contentType: 'application/vnd.android.package-archive' })
    expect(plan.download).toEqual({ path: '/srv/muse-downloads/android/0.2.0/Muse-0.2.0.apk', url: 'https://muse.aigc-pipeline.cn/downloads/android/0.2.0/Muse-0.2.0.apk' })
    expect(plan.feed.key).toBe(ANDROID_FEED_KEY)
    expect(ANDROID_FEED_KEY).toBe('releases/feeds/android/download.json')
    expect(JSON.parse(plan.feed.contents)).toEqual({
      schemaVersion: 1, target: 'android', version: '0.2.0', releasedAt: '2026-12-02T06:00:00.000Z', name: 'Muse-0.2.0.apk', size: 87_645_894, sha256,
      url: 'https://muse.aigc-pipeline.cn/downloads/android/0.2.0/Muse-0.2.0.apk',
    })
    expect(plan.feed.sha256).toBe(createHash('sha256').update(plan.feed.contents).digest('hex'))
  })

  it('writes the feed the phone app reads for its update check', () => {
    const gatewayFile = fileURLToPath(new URL('../../../third_party/muse-android/mobile/muse-gateway.json', import.meta.url))
    const { androidUpdateFeed } = JSON.parse(readFileSync(gatewayFile, 'utf8')) as { androidUpdateFeed: string }
    expect(androidUpdateFeed).toBe(`https://muse.tos-cn-beijing.volces.com/${ANDROID_FEED_KEY}`)
  })

  it("hands the server's login shell one bash command with plain-word arguments", () => {
    const command = gatewayInstallCommand({ version: '0.2.2', name: 'Muse-0.2.2.apk', size: 87_653_565 })
    const script = /^bash -c '([^']*)' (.*)$/su.exec(command)
    expect(script).not.toBeNull()
    expect(script?.[2]).toBe(`muse-android-download ${ANDROID_DOWNLOAD_ROOT} 0.2.2 Muse-0.2.2.apk 87653565`)
    // zsh expands a word that starts with '='.
    expect(command.split(/\s+/u).some(word => word.startsWith('='))).toBe(false)
    expect(() => gatewayInstallCommand({ version: '0.2.2', name: 'Muse-0.2.2.apk; rm -rf /', size: 1 })).toThrow(/invalid APK facts/u)
    expect(() => gatewayInstallCommand({ version: '0.2.2-test', name: 'Muse-0.2.2-test.apk', size: 1 })).toThrow(/invalid APK facts/u)
    expect(() => gatewayInstallCommand({ version: '0.2.2', name: 'Muse-0.2.2.apk', size: 0 })).toThrow(/invalid APK facts/u)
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
      expect(first.stdout).toContain('"stage":"download-verified","copied":"installed"')
      expect(fixture.original()).toBe('source path changed')
      expect(fixture.read('releases/android/0.2.0/Muse-0.2.0.apk')).toBe('verified bytes')
      expect(fixture.served('0.2.0/Muse-0.2.0.apk')).toBe('verified bytes')
      const original = fixture.read(ANDROID_FEED_KEY)
      const manifest: unknown = JSON.parse(original)
      expect(manifest).toMatchObject({ sha256: createHash('sha256').update('verified bytes').digest('hex'),
        url: 'https://muse.aigc-pipeline.cn/downloads/android/0.2.0/Muse-0.2.0.apk' })
      const again = fixture.run('0.2.0', 200099, { releasedAt: '2026-12-03T06:00:00Z' })
      expect(again.status, again.stderr).toBe(0)
      expect(again.stdout).toContain('"copied":"exists"')
      expect(fixture.read(ANDROID_FEED_KEY)).toBe(original)
      const next = fixture.run('0.2.1', 200199)
      expect(next.status, next.stderr).toBe(0)
      expect(next.stdout).toContain('"stage":"previous-verified","version":"0.2.0","versionCode":200099,"certificate":"same"')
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

  it('stops with how to set the server address when none is set, and reads it from the config file', () => {
    const home = mkdtempSync(join(tmpdir(), 'muse-android-address-'))
    try {
      const fixture = publisherFixture(home)
      const none = fixture.run('0.2.0', 200099, { serverAddress: 'none' })
      expect(none.status).toBe(1)
      expect(none.stderr).toContain('the server address is not set')
      expect(none.stderr).toContain('MUSE_SERVER_HOST')
      expect(fixture.has('releases/android/0.2.0/Muse-0.2.0.apk')).toBe(false)
      const fromFile = fixture.run('0.2.0', 200099, { serverAddress: 'file', dry: true })
      expect(fromFile.status, fromFile.stderr).toBe(0)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('needs the server connection before it writes anything, and never replaces a different file on the gateway', () => {
    const home = mkdtempSync(join(tmpdir(), 'muse-android-gateway-'))
    try {
      const fixture = publisherFixture(home)
      const offline = fixture.run('0.2.0', 200099, { masterDown: true })
      expect(offline.status).toBe(1)
      expect(offline.stderr).toContain('no ssh master connection')
      expect(fixture.has('releases/android/0.2.0/Muse-0.2.0.apk')).toBe(false)
      expect(fixture.has(ANDROID_FEED_KEY)).toBe(false)
      fixture.serve('0.2.0/Muse-0.2.0.apk', 'someone else')
      const clash = fixture.run('0.2.0', 200099)
      expect(clash.status).toBe(1)
      expect(clash.stderr).toContain('differs from the verified APK')
      expect(fixture.served('0.2.0/Muse-0.2.0.apk')).toBe('someone else')
      expect(fixture.has(ANDROID_FEED_KEY)).toBe(false)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('stops before it writes anything when phones holding the live release could not update to the APK', () => {
    const home = mkdtempSync(join(tmpdir(), 'muse-android-updatable-'))
    try {
      const fixture = publisherFixture(home)
      expect(fixture.run('0.2.0', 200099).status).toBe(0)
      const live = fixture.read(ANDROID_FEED_KEY)
      for (const [options, message] of [
        [{ previousCert: 'b'.repeat(64) }, 'different signing certificates'],
        [{ previousCode: 200199 }, 'versionCode 200199 is not above the live 0.2.0\'s 200199'],
        [{ previousPackage: 'fixture.other' }, 'the live 0.2.0 APK has a different application ID'],
      ] as const) {
        for (const dry of [true, false]) {
          const refused = fixture.run('0.2.1', 200199, { ...options, dry })
          expect(refused.status).toBe(1)
          expect(refused.stderr).toContain(message)
        }
      }
      fixture.serve('0.2.0/Muse-0.2.0.apk', 'tampered bytes')
      const tampered = fixture.run('0.2.1', 200199, { dry: true })
      expect(tampered.status).toBe(1)
      expect(tampered.stderr).toContain('the live 0.2.0 APK differs from its manifest')
      fixture.serve('0.2.0/Muse-0.2.0.apk', 'verified bytes')
      expect(fixture.has('releases/android/0.2.1/Muse-0.2.1.apk')).toBe(false)
      expect(existsSync(join(home, 'server', '0.2.1'))).toBe(false)
      expect(fixture.read(ANDROID_FEED_KEY)).toBe(live)
      const checked = fixture.run('0.2.1', 200199, { dry: true })
      expect(checked.status, checked.stderr).toBe(0)
      expect(checked.stdout).toContain('"stage":"previous-verified","version":"0.2.0","versionCode":200099,"certificate":"same"')
      expect(checked.stdout).toContain('"stage":"validated"')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('puts back a saved manifest whose APK the gateway still serves, and nothing else', () => {
    const home = mkdtempSync(join(tmpdir(), 'muse-android-restore-'))
    try {
      const fixture = publisherFixture(home)
      expect(fixture.run('0.2.0', 200099).status).toBe(0)
      const before = fixture.read(ANDROID_FEED_KEY)
      expect(fixture.run('0.2.1', 200199).status).toBe(0)
      const restored = fixture.restore(before)
      expect(restored.status, restored.stderr).toBe(0)
      expect(restored.stdout).toContain('"stage":"restored","version":"0.2.0","changed":true,"replaced":"0.2.1"')
      expect(fixture.read(ANDROID_FEED_KEY)).toBe(before)
      expect(fixture.restore(before).stdout).toContain('"changed":false')
      const missing = before.replaceAll('0.2.0', '0.1.9')
      const refused = fixture.restore(missing)
      expect(refused.status).toBe(1)
      expect(refused.stderr).toContain('the public object is unavailable')
      expect(fixture.read(ANDROID_FEED_KEY)).toBe(before)
      expect(fixture.restore('{"version":"0.2.0"}').stderr).toContain('the saved download feed is invalid')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
