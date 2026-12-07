import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  checkAndroidUpdate,
  formatMegabytes,
  isNewerVersion,
  readAndroidFeed,
} from './app-update.ts'

const VALID_SHA = '8c2231bf4618c90af54dd3e3c91791c9868016321c2b8f5615d4f5e472725ff3'
const FEED_URL = 'https://muse.tos-cn-beijing.volces.com/releases/feeds/android/download.json'
const gateway = JSON.parse(readFileSync(new URL('../../muse-gateway.json', import.meta.url), 'utf8')) as { androidUpdateFeed: string }

// The feed exactly as publish-muse-android.mjs writes it.
function feed(version: string, overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    target: 'android',
    version,
    releasedAt: '2026-12-03T14:23:57.504Z',
    name: `Muse-${version}.apk`,
    size: 87_653_565,
    sha256: VALID_SHA,
    url: `https://muse.aigc-pipeline.cn/downloads/android/${version}/Muse-${version}.apk`,
    ...overrides,
  }
}

function answering(body: unknown, init: ResponseInit = {}, seen: { url?: string; headers?: Record<string, string> }[] = []): typeof globalThis.fetch {
  return async (input, request) => {
    seen.push({ url: String(input), headers: request?.headers as Record<string, string> })
    return new Response(body === null ? null : typeof body === 'string' ? body : JSON.stringify(body), { status: 200, ...init })
  }
}

test('isNewerVersion respects semver ordering and prerelease channels', () => {
  assert.equal(isNewerVersion('0.3.11', '0.3.10'), true)
  assert.equal(isNewerVersion('v0.4.0', '0.3.10'), true)
  assert.equal(isNewerVersion('0.3.10', '0.3.10'), false)
  assert.equal(isNewerVersion('0.3.9', '0.3.10'), false)
  assert.equal(isNewerVersion('0.4.0-rc.1', '0.3.10'), true)
  assert.equal(isNewerVersion('0.4.0-rc.2', '0.4.0-rc.1'), true)
  assert.equal(isNewerVersion('0.4.0', '0.4.0-rc.2'), true)
  assert.equal(isNewerVersion('0.4.0-rc.2', '0.4.0'), false)
  assert.equal(isNewerVersion('not-a-version', '0.3.10'), false)
})

test('the app reads the Muse feed the publish script writes, not DS Bot releases', () => {
  assert.equal(gateway.androidUpdateFeed, FEED_URL)
})

test('a newer Muse release is offered with its gateway download address and SHA-256', async () => {
  const seen: { url?: string; headers?: Record<string, string> }[] = []
  const result = await checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, fetch: answering(feed('0.2.2'), { headers: { etag: '"f2"' } }, seen) })
  assert.deepEqual(result, {
    status: 'available',
    etag: '"f2"',
    release: {
      version: '0.2.2',
      apkName: 'Muse-0.2.2.apk',
      sha256: VALID_SHA,
      size: 87_653_565,
      downloadUrls: ['https://muse.aigc-pipeline.cn/downloads/android/0.2.2/Muse-0.2.2.apk'],
    },
  })
  assert.equal(seen[0].url, FEED_URL)
  assert.equal(seen[0].headers?.['user-agent'], 'Muse-Android/0.2.1')
  assert.equal(seen[0].headers?.['if-none-match'], undefined)
})

test('the same or an older Muse release is up to date, and a 304 is unchanged', async () => {
  assert.deepEqual(await checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, fetch: answering(feed('0.2.1')) }), { status: 'up-to-date', currentVersion: '0.2.1' })
  assert.equal((await checkAndroidUpdate({ currentVersion: '0.3.0', feedUrl: FEED_URL, fetch: answering(feed('0.2.2')) })).status, 'up-to-date')
  const seen: { url?: string; headers?: Record<string, string> }[] = []
  const unchanged = await checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, etag: '"f1"', fetch: answering(null, { status: 304 }, seen) })
  assert.deepEqual(unchanged, { status: 'unchanged' })
  assert.equal(seen[0].headers?.['if-none-match'], '"f1"')
})

test('a release without a valid SHA-256 or HTTPS download address is never offered', () => {
  assert.throws(() => readAndroidFeed(feed('0.2.2', { sha256: undefined })), /SHA-256/u)
  assert.throws(() => readAndroidFeed(feed('0.2.2', { sha256: 'A'.repeat(64) })), /SHA-256/u)
  assert.throws(() => readAndroidFeed(feed('0.2.2', { sha256: 'a'.repeat(63) })), /SHA-256/u)
  assert.throws(() => readAndroidFeed(feed('0.2.2', { url: 'http://muse.aigc-pipeline.cn/downloads/android/0.2.2/Muse-0.2.2.apk' })), /HTTPS/u)
  assert.throws(() => readAndroidFeed(feed('0.2.2', { url: 'https://user:pass@muse.aigc-pipeline.cn/x.apk' })), /HTTPS/u)
  assert.throws(() => readAndroidFeed(feed('0.2.2', { url: 'http://localhost:19611/x.apk' })), /HTTPS/u)
  assert.equal(readAndroidFeed(feed('0.2.2', { url: 'http://localhost:19611/x.apk' }), { allowLoopbackHttp: true }).downloadUrls[0], 'http://localhost:19611/x.apk')
})

test('a malformed feed is refused before any download', async () => {
  for (const bad of [
    null, [], 'text', feed('0.2.2', { schemaVersion: 2 }), feed('0.2.2', { target: 'mac-arm64' }), feed('v0.2.2'), feed('later'),
    feed('0.2.2', { name: '../Muse.apk' }), feed('0.2.2', { name: 'Muse.exe' }), feed('0.2.2', { size: 0 }), feed('0.2.2', { size: 1.5 }),
  ]) {
    assert.throws(() => readAndroidFeed(bad), /invalid/u, JSON.stringify(bad))
  }
  await assert.rejects(checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, fetch: answering('{not json') }), /invalid/u)
  await assert.rejects(checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, fetch: answering('x'.repeat(20_000)) }), /invalid/u)
})

test('an unreachable feed or an error answer asks the person to try later', async () => {
  const offline: typeof globalThis.fetch = async () => { throw new TypeError('Network request failed') }
  await assert.rejects(checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, fetch: offline }), /Try again later/u)
  await assert.rejects(checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, fetch: answering('denied', { status: 403 }) }), /Try again later/u)
})

test('the feed must be HTTPS and must not redirect to plain HTTP', async () => {
  await assert.rejects(checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: 'http://muse.tos-cn-beijing.volces.com/x.json', fetch: answering(feed('0.2.2')) }), /HTTPS/u)
  const downgrade: typeof globalThis.fetch = async () => {
    const response = new Response(JSON.stringify(feed('0.2.2')), { status: 200 })
    Object.defineProperty(response, 'url', { value: 'http://downgrade.example/download.json' })
    return response
  }
  await assert.rejects(checkAndroidUpdate({ currentVersion: '0.2.1', feedUrl: FEED_URL, fetch: downgrade }), /insecure address/u)
})

test('formatMegabytes rounds large sizes and keeps one decimal for small ones', () => {
  assert.equal(formatMegabytes(87_653_565), '84 MB')
  assert.equal(formatMegabytes(5 * 1024 * 1024), '5.0 MB')
  assert.equal(formatMegabytes(0), '')
})
