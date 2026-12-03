/**
 * Publish one Muse Android APK to TOS for the download page's 手机版 block: the APK under
 * `releases/android/<version>/` and its manifest at `releases/feeds/android/download.json`, which the console reads
 * beside the desktop ones (services/muse-console/download.mjs).
 *
 * It verifies a private copy of the APK before uploading that copy. The build's signed manifest supplies the gateway,
 * package and version. The APK is written once, the download feed advances conditionally, and public read-back verifies
 * both objects. Credentials come from the environment, as for the desktop publish (publish-muse-tos.mjs), and
 * are never printed.
 *
 *   node apps/desktop/scripts/publish-muse-android.mjs --apk <file> --version 0.2.0 --cert-sha256 <hex> [--released-at <iso>] [--dry-run]
 */
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { downloadManifestFromBytes } from './muse-download-manifest.mjs'

const require = createRequire(import.meta.url)
const { versionCode } = require('../../../third_party/muse-android/mobile/app.config.js')
const { expo: { android: { package: androidPackage } } } = require('../../../third_party/muse-android/mobile/app.json')
const { productionOrigin, androidManifestKey } = require('../../../third_party/muse-android/mobile/muse-gateway.json')
const RELEASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u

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
  if (typeof version !== 'string' || !RELEASE_VERSION.test(version)) throw new Error('Muse Android: the version must be a plain release version such as 0.2.0')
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

/** Read the Android package, numeric version code and release name from aapt2's package line.
 * @param {string} output The output of aapt2 dump badging.
 * @returns {{applicationId:string,versionCode:number,versionName:string}|null} The package identity, or null if it is missing.
 */
export function apkIdentityOf(output) {
  const fields = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/mu.exec(output)
  if (!fields || !Number.isSafeInteger(Number(fields[2]))) return null
  return { applicationId: fields[1], versionCode: Number(fields[2]), versionName: fields[3] }
}

/** Read the signed gateway origin from aapt2's application-level metadata.
 * @param {string} output The output of aapt2 dump xmltree for AndroidManifest.xml.
 * @returns {string|null} The gateway when it was declared exactly once on the application.
 */
export function apkGatewayOf(output) {
  const active = [], found = []
  for (const block of output.split(/(?=^[ \t]*E: )/mu)) {
    const node = /^([ \t]*)E: ([^\s]+)/u.exec(block)
    if (!node) continue
    const depth = node[1].length, tag = node[2]
    while (active.length && active.at(-1).depth >= depth) active.pop()
    if (tag === 'meta-data' && active.at(-1)?.tag === 'application') {
      const attributes = [...block.matchAll(/^[ \t]*A: (?:http:\/\/schemas\.android\.com\/apk\/res\/android:|android:)(name|value)(?:\(0x[0-9a-f]+\))?="([^"\r\n]*)"/gmu)]
      const names = attributes.filter(match => match[1] === 'name')
      if (names.length === 1 && names[0][2] === androidManifestKey) {
        const values = attributes.filter(match => match[1] === 'value')
        found.push(values.length === 1 ? values[0][2] : null)
      }
    }
    active.push({ depth, tag })
  }
  return found.length === 1 ? found[0] : null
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

function compareVersions(left, right) {
  const a = left.split('.').map(BigInt), b = right.split('.').map(BigInt)
  for (let index = 0; index < a.length; index++) {
    if (a[index] < b[index]) return -1
    if (a[index] > b[index]) return 1
  }
  return 0
}

function publicObject(key, timeout = 1_800_000) {
  return fetch(PUBLIC + '/' + key, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout) })
}

async function currentFeed(plan) {
  const response = await publicObject(plan.feed.key, 30_000)
  if (response.status === 404) {
    await response.body?.cancel()
    return null
  }
  if (!response.ok || !response.body) throw new Error('Muse Android: the current download feed could not be read')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 16_384) throw new Error('Muse Android: the current download feed is too large')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  let value
  try { value = JSON.parse(bytes.toString('utf8')) }
  catch (error) { throw new Error('Muse Android: the current download feed is invalid', { cause: error }) }
  if (value?.schemaVersion !== 1 || value.target !== 'android' || typeof value.version !== 'string' || !RELEASE_VERSION.test(value.version)) {
    throw new Error('Muse Android: the current download feed is invalid')
  }
  try { downloadManifestFromBytes('android', value) }
  catch (error) { throw new Error('Muse Android: the current download feed is invalid', { cause: error }) }
  const order = compareVersions(value.version, plan.manifest.version)
  if (order > 0) throw new Error('Muse Android: a newer version is already on the download page')
  const same = order === 0
  if (same && (value.version !== plan.manifest.version || value.sha256 !== plan.apk.sha256 || value.size !== plan.apk.size
    || value.name !== plan.manifest.name || value.url !== plan.manifest.url)) {
    throw new Error('Muse Android: the download feed already names a different APK for this version')
  }
  const etag = response.headers.get('etag')
  if (!same && (etag === null || !/^"[^"]+"$/u.test(etag))) throw new Error('Muse Android: the download feed has no strong ETag')
  return { same, etag, size, sha256: createHash('sha256').update(bytes).digest('hex') }
}

async function verifyPublic(key, expected, expectedSize) {
  const response = await publicObject(key)
  if (!response.ok || !response.body) throw new Error('Muse Android: the public object is unavailable')
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > expectedSize) break
    hash.update(chunk)
  }
  if (hash.digest('hex') !== expected || bytes !== expectedSize) throw new Error('Muse Android: the public object differs from the verified APK or manifest')
}

async function publishApk(path, plan) {
  if (required('MUSE_TOS_BUCKET') !== 'muse' || required('MUSE_TOS_REGION') !== 'cn-beijing'
    || required('MUSE_TOS_S3_ENDPOINT') !== 'https://tos-s3-cn-beijing.volces.com'
    || required('MUSE_TOS_PUBLIC_BASE_URL') !== PUBLIC
    || required('MUSE_TOS_PREFIX') !== 'releases') throw new Error('Muse Android: upload destination differs from the sealed application feeds')
  const credentials = { accessKeyId: required('VOLCENGINE_ACCESS_KEY_ID'), secretAccessKey: required('VOLCENGINE_SECRET_ACCESS_KEY') }
  const current = await currentFeed(plan)
  const client = new S3Client({ region: 'cn-beijing', endpoint: 'https://tos-s3-cn-beijing.volces.com', credentials,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 1 })
  try {
    if (!current?.same) {
      const stream = createReadStream(path)
      try {
        await client.send(new PutObjectCommand({ Bucket: 'muse', Key: plan.apk.key, Body: stream, ContentLength: plan.apk.size,
          ContentType: plan.apk.contentType, CacheControl: 'public, max-age=31536000, immutable', IfNoneMatch: '*' }),
        { abortSignal: AbortSignal.timeout(1_800_000) })
      } catch (error) {
        // A retry may find the same immutable APK. Public read-back verifies its identity before the feed changes.
        if (error.$metadata?.httpStatusCode !== 412) throw error
      } finally {
        stream.destroy()
        await finished(stream, { cleanup: true }).catch(error => {
          if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error
        })
      }
    }
    await verifyPublic(plan.apk.key, plan.apk.sha256, plan.apk.size)
    console.log(JSON.stringify({ stage: 'apk-verified', key: plan.apk.key, sha256: plan.apk.sha256, size: plan.apk.size }))
    const receipt = current?.same ? current : { sha256: plan.feed.sha256, size: Buffer.byteLength(plan.feed.contents) }
    if (!current?.same) {
      const condition = current === null ? { IfNoneMatch: '*' } : { IfMatch: current.etag }
      try {
        await client.send(new PutObjectCommand({ Bucket: 'muse', Key: plan.feed.key, Body: plan.feed.contents, ...condition,
          ContentType: plan.feed.contentType, CacheControl: 'no-cache, max-age=0, must-revalidate' }), { abortSignal: AbortSignal.timeout(30_000) })
      } catch (error) {
        if (![409, 412].includes(error.$metadata?.httpStatusCode)) throw error
        throw new Error('Muse Android: the download feed changed. Check the current version before retrying.', { cause: error })
      }
    }
    await verifyPublic(plan.feed.key, receipt.sha256, receipt.size)
    console.log(JSON.stringify({ stage: 'feed-verified', key: plan.feed.key, sha256: receipt.sha256 }))
    console.log(JSON.stringify({ stage: 'published', version: plan.manifest.version, url: plan.manifest.url }))
  } finally { client.destroy() }
}

async function main() {
  const { values } = parseArgs({ options: {
    apk: { type: 'string' }, version: { type: 'string' }, 'cert-sha256': { type: 'string' },
    'released-at': { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
  } })
  if (!values.apk || !values.version || !values['cert-sha256']) throw new Error('Muse Android: --apk, --version and --cert-sha256 are required')
  if (!RELEASE_VERSION.test(values.version)) throw new Error('Muse Android: the version must be a plain release version such as 0.2.0')
  const expectedCert = values['cert-sha256'].replaceAll(':', '').toLowerCase()
  if (!/^[0-9a-f]{64}$/u.test(expectedCert)) throw new Error("Muse Android: --cert-sha256 must be the release certificate's SHA-256")
  if (!(await stat(values.apk)).isFile()) throw new Error('Muse Android: --apk must name a file')

  const directory = await mkdtemp(join(tmpdir(), 'muse-android-publish-'))
  const apk = join(directory, 'verified.apk')
  try {
    await copyFile(values.apk, apk, constants.COPYFILE_EXCL)
    await chmod(apk, 0o400)
    const size = (await stat(apk)).size, sha256 = await digestOf(apk)
    const env = toolEnvironment()
    const certs = certificateDigests(execFileSync(buildTool('apksigner'), ['verify', '--print-certs', apk], { encoding: 'utf8', env }))
    if (certs.length !== 1 || certs[0] !== expectedCert) throw new Error('Muse Android: the APK is not signed with the release key')
    const aapt2 = buildTool('aapt2'), read = args => execFileSync(aapt2, args, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })
    const identity = apkIdentityOf(read(['dump', 'badging', apk]))
    if (identity?.applicationId !== androidPackage) throw new Error('Muse Android: the APK has a different application ID')
    if (identity.versionName !== values.version || identity.versionCode !== versionCode(values.version)) {
      throw new Error("Muse Android: the APK's version name or code differs from --version")
    }
    const gateway = apkGatewayOf(read(['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk]))
    if (gateway !== productionOrigin) throw new Error('Muse Android: rebuild the APK for the company gateway before publishing')
    const plan = androidPublishPlan({ version: values.version, releasedAt: values['released-at'] ?? new Date().toISOString(), size, sha256 })
    if (values['dry-run']) {
      console.log(JSON.stringify({ stage: 'validated', version: values.version, certificate: 'release', apk: plan.apk,
        feed: { key: plan.feed.key, sha256: plan.feed.sha256 }, manifest: plan.manifest }))
      return
    }
    await publishApk(apk, plan)
  } finally { await rm(directory, { recursive: true, force: true }) }
}

if (import.meta.filename === process.argv[1]) {
  main().catch(error => {
    console.error(JSON.stringify({ stage: 'failed', errorName: error.name, status: error.$metadata?.httpStatusCode ?? null,
      detail: error.message.startsWith('Muse ') ? error.message : 'Upload or public verification failed; reconcile objects before retrying.' }))
    process.exitCode = 1
  })
}
