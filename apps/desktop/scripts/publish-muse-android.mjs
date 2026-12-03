/**
 * Publish one Muse Android APK to TOS for the download page's 手机版 block: the APK under
 * `releases/android/<version>/` and its manifest at `releases/feeds/android/download.json`, which the console reads
 * beside the desktop ones (services/muse-console/download.mjs).
 *
 * Before anything is sent it checks the APK: its SHA-256 and size, its version name against `--version`, and its signing
 * certificate against `--cert-sha256` (the release key's fingerprint), so a test build signed with the debug key is never
 * published. The APK is written once (`If-None-Match: *`) and both objects are read back from the public address and
 * compared byte for byte. Credentials come from the environment, as for the desktop publish (publish-muse-tos.mjs), and
 * are never printed.
 *
 *   node apps/desktop/scripts/publish-muse-android.mjs --apk <file> --version 0.2.0 --cert-sha256 <hex> [--released-at <iso>] [--dry-run]
 */
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { downloadManifestFromBytes } from './muse-download-manifest.mjs'

/** Public object store root, the same one the desktop installers are served from. */
const PUBLIC = 'https://muse.tos-cn-beijing.volces.com'
/** Where the download page reads the Android manifest. */
export const ANDROID_FEED_KEY = 'releases/feeds/android/download.json'

/**
 * The two objects one Android release writes.
 * @param {{version: string, releasedAt: string, size: number, sha256: string}} facts The APK's verified version, release time, size and digest.
 * @returns {{apk: {key: string, size: number, sha256: string, contentType: string}, feed: {key: string, contents: string, sha256: string, contentType: string}, manifest: object}} The APK object, the manifest object and the manifest itself.
 * @throws {Error} When the version is not a plain release version or a fact is malformed.
 */
export function androidPublishPlan({ version, releasedAt, size, sha256 }) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) throw new Error('Muse Android: the version must be a plain release version such as 0.2.0')
  if (typeof releasedAt !== 'string' || Number.isNaN(Date.parse(releasedAt))) throw new Error('Muse Android: invalid release time')
  const name = `Muse-${version}.apk`
  const key = `releases/android/${version}/${name}`
  const manifest = downloadManifestFromBytes('android', { version, releasedAt: new Date(releasedAt).toISOString(), name, size, sha256, url: `${PUBLIC}/${key}` })
  const contents = `${JSON.stringify(manifest, null, 2)}\n`
  return {
    apk: { key, size, sha256, contentType: 'application/vnd.android.package-archive' },
    feed: { key: ANDROID_FEED_KEY, contents, sha256: createHash('sha256').update(contents).digest('hex'), contentType: 'application/json' },
    manifest,
  }
}

/**
 * The signing certificate digests `apksigner verify --print-certs` reports.
 * @param {string} output The tool's standard output.
 * @returns {string[]} The distinct lowercase hex SHA-256 digests: one per signing certificate, however many signature schemes name it.
 */
export function certificateDigests(output) {
  return [...new Set([...output.matchAll(/certificate SHA-256 digest:\s*([0-9a-fA-F:]{64,95})/gu)].map(match => match[1].replaceAll(':', '').toLowerCase()))]
}

/**
 * The version name `aapt2 dump badging` reports.
 * @param {string} output The tool's standard output.
 * @returns {string | null} The version name, or null when the output names none.
 */
export function versionNameOf(output) {
  return /versionName='([^']+)'/u.exec(output)?.[1] ?? null
}

// The Android build tools run on Java; outside a shell that set JAVA_HOME they use the JDK the APK build uses.
function toolEnvironment() {
  if (process.env.JAVA_HOME) return process.env
  const root = join(homedir(), '.muse-android', 'jdk')
  const jdk = readdirSync(root).map(entry => join(root, entry, 'Contents', 'Home')).find(home => existsSync(join(home, 'bin', 'java')))
  if (!jdk) throw new Error('Muse Android: no Java found to run the Android build tools')
  return { ...process.env, JAVA_HOME: jdk, PATH: `${join(jdk, 'bin')}:${process.env.PATH ?? ''}` }
}

function buildTool(name) {
  const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk')
  const versions = readdirSync(join(sdk, 'build-tools')).filter(entry => /^\d+\.\d+\.\d+$/u.test(entry))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const latest = versions.at(-1)
  if (!latest) throw new Error('Muse Android: no Android build tools found to check the APK')
  return join(sdk, 'build-tools', latest, name)
}

async function digestOf(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function required(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Muse Android: ${name} must be configured privately`)
  return value
}

async function main() {
  const { values } = parseArgs({ options: {
    apk: { type: 'string' }, version: { type: 'string' }, 'cert-sha256': { type: 'string' },
    'released-at': { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
  } })
  if (!values.apk || !values.version || !values['cert-sha256']) throw new Error('Muse Android: --apk, --version and --cert-sha256 are required')
  const expectedCert = values['cert-sha256'].replaceAll(':', '').toLowerCase()
  if (!/^[0-9a-f]{64}$/u.test(expectedCert)) throw new Error('Muse Android: --cert-sha256 must be the release certificate\'s SHA-256')
  const size = statSync(values.apk).size
  const sha256 = await digestOf(values.apk)
  const env = toolEnvironment()
  const certs = certificateDigests(execFileSync(buildTool('apksigner'), ['verify', '--print-certs', values.apk], { encoding: 'utf8', env }))
  if (certs.length !== 1 || certs[0] !== expectedCert) throw new Error('Muse Android: the APK is not signed with the release key')
  const versionName = versionNameOf(execFileSync(buildTool('aapt2'), ['dump', 'badging', values.apk], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 }))
  if (versionName !== values.version) throw new Error('Muse Android: the APK\'s version differs from --version')
  const plan = androidPublishPlan({ version: values.version, releasedAt: values['released-at'] ?? new Date().toISOString(), size, sha256 })
  if (values['dry-run']) {
    console.log(JSON.stringify({ stage: 'validated', version: values.version, certificate: 'release', apk: plan.apk, feed: { key: plan.feed.key, sha256: plan.feed.sha256 }, manifest: plan.manifest }))
    return
  }
  if (required('MUSE_TOS_BUCKET') !== 'muse' || required('MUSE_TOS_REGION') !== 'cn-beijing'
    || required('MUSE_TOS_S3_ENDPOINT') !== 'https://tos-s3-cn-beijing.volces.com'
    || required('MUSE_TOS_PUBLIC_BASE_URL') !== PUBLIC
    || required('MUSE_TOS_PREFIX') !== 'releases') throw new Error('Muse Android: upload destination differs from the sealed application feeds')
  const client = new S3Client({ region: 'cn-beijing', endpoint: 'https://tos-s3-cn-beijing.volces.com',
    credentials: { accessKeyId: required('VOLCENGINE_ACCESS_KEY_ID'), secretAccessKey: required('VOLCENGINE_SECRET_ACCESS_KEY') },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 1 })
  async function verifyPublic(key, expected, expectedSize) {
    const response = await fetch(`${PUBLIC}/${key}`, { cache: 'no-store', signal: AbortSignal.timeout(1_800_000) })
    if (!response.ok || !response.body) throw new Error('Muse Android: the public object is unavailable')
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of response.body) { bytes += chunk.length; hash.update(chunk) }
    if (hash.digest('hex') !== expected || bytes !== expectedSize) throw new Error('Muse Android: the public object differs from the verified APK or manifest')
  }
  try {
    const stream = createReadStream(values.apk)
    try {
      await client.send(new PutObjectCommand({ Bucket: 'muse', Key: plan.apk.key, Body: stream, ContentLength: plan.apk.size,
        ContentType: plan.apk.contentType, CacheControl: 'public, max-age=31536000, immutable', IfNoneMatch: '*' }),
      { abortSignal: AbortSignal.timeout(1_800_000) })
    } catch (error) {
      // 412: this version's APK is already there; the read-back below decides whether it is the same file.
      if (error.$metadata?.httpStatusCode !== 412) throw error
    } finally {
      stream.destroy()
      await finished(stream, { cleanup: true }).catch(error => {
        if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error
      })
    }
    await verifyPublic(plan.apk.key, plan.apk.sha256, plan.apk.size)
    console.log(JSON.stringify({ stage: 'apk-verified', key: plan.apk.key, sha256: plan.apk.sha256, size: plan.apk.size }))
    await client.send(new PutObjectCommand({ Bucket: 'muse', Key: plan.feed.key, Body: plan.feed.contents,
      ContentType: plan.feed.contentType, CacheControl: 'no-cache, max-age=0, must-revalidate' }),
    { abortSignal: AbortSignal.timeout(30_000) })
    await verifyPublic(plan.feed.key, plan.feed.sha256, Buffer.byteLength(plan.feed.contents))
    console.log(JSON.stringify({ stage: 'feed-verified', key: plan.feed.key, sha256: plan.feed.sha256 }))
    console.log(JSON.stringify({ stage: 'published', version: values.version, url: plan.manifest.url }))
  } finally { client.destroy() }
}

if (import.meta.filename === process.argv[1]) {
  main().catch(error => {
    console.error(JSON.stringify({ stage: 'failed', errorName: error.name, status: error.$metadata?.httpStatusCode ?? null,
      detail: error.message.startsWith('Muse ') ? error.message : 'Upload or public verification failed; reconcile objects before retrying.' }))
    process.exitCode = 1
  })
}
