/**
 * Publish one Muse Android APK: the download page's 手机版 block and the app's own update check read its manifest at
 * `releases/feeds/android/download.json` (services/muse-console/download.mjs, third_party/muse-android/mobile/src/muse/release.ts).
 *
 * TOS refuses to serve APK files on its default domain (400 ApkDownloadForbidden), so the gateway serves them: nginx maps
 * `<gateway>/downloads/` to `/srv/muse-downloads/` on the server (/etc/nginx/muse-downloads.locations.conf). One release
 * writes the APK to TOS as the archived copy under `releases/android/<version>/`, copies it over ssh to
 * `/srv/muse-downloads/android/<version>/`, and then advances the manifest, whose `url` is the gateway address.
 *
 * It verifies a private copy of the APK before uploading that copy. The build's signed manifest supplies the gateway,
 * package and version. Android installs an update only with the same signing certificate and a higher versionCode, so
 * before anything is written, and on --dry-run too, it downloads the APK the live manifest names, checks it against
 * that manifest, and requires the new APK to have the same single certificate and package and a higher versionCode.
 * Every file is written once and never replaced; the manifest advances conditionally from the manifest it checked. Read-back
 * verifies the archived APK (size and MD5 ETag), the gateway download (SHA-256 of the bytes) and the manifest. TOS
 * credentials come from the environment, as for the desktop publish (publish-muse-tos.mjs), and are never printed.
 * The server is reached the way deploy/console/release.sh reaches it:
 *   MUSE_SERVER_HOST      the server address, or a line MUSE_SERVER_HOST=<address> in ~/.config/muse/server.env (MUSE_SERVER_ENV names another file); no default
 *   MUSE_RELEASE_SERVER   the whole ssh destination instead of root@$MUSE_SERVER_HOST
 *   MUSE_RELEASE_MASTER   control socket of a running master connection (default ~/.ssh/muse-server-control)
 *   MUSE_RELEASE_DIRECT=1 log in with your own ssh key when no master connection runs
 *
 *   node apps/desktop/scripts/publish-muse-android.mjs --apk <file> --version 0.2.0 --cert-sha256 <hex> [--released-at <iso>] [--dry-run]
 *   node apps/desktop/scripts/publish-muse-android.mjs --restore-feed <saved download.json>
 *
 * --restore-feed puts back a manifest saved before a release (third_party/muse-android/scripts/release-apk.sh keeps one):
 * the download page and apps that have not updated yet see that version again. It first checks that the manifest's
 * address still downloads its APK, and replaces only the manifest it read. Installed newer apps stay as they are.
 */
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, createWriteStream, existsSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { finished, pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { downloadManifestFromBytes } from './muse-download-manifest.mjs'

const require = createRequire(import.meta.url)
const { versionCode } = require('../../../third_party/muse-android/mobile/app.config.js')
const { expo: { android: { package: androidPackage } } } = require('../../../third_party/muse-android/mobile/app.json')
const { productionOrigin, androidManifestKey, androidUpdateFeed } = require('../../../third_party/muse-android/mobile/muse-gateway.json')
const RELEASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u

/** Public object store root, the same one the desktop installers are served from. */
const PUBLIC = 'https://muse.tos-cn-beijing.volces.com'
/** Where the download page reads the Android manifest. */
export const ANDROID_FEED_KEY = 'releases/feeds/android/download.json'
/** The folder nginx serves as `<gateway>/downloads/android/` (/etc/nginx/muse-downloads.locations.conf). */
export const ANDROID_DOWNLOAD_ROOT = '/srv/muse-downloads/android'
if (`${PUBLIC}/${ANDROID_FEED_KEY}` !== androidUpdateFeed) throw new Error("Muse Android: the app's update feed differs from the published manifest")

/**
 * The three files one Android release writes.
 * @param {{version: string, releasedAt: string, size: number, sha256: string}} facts The APK's verified version, release time, size and digest.
 * @returns {{apk: {key: string, size: number, sha256: string, contentType: string}, download: {path: string, url: string}, feed: {key: string, contents: string, sha256: string, contentType: string}, manifest: object}} The archived APK object, the APK's place on the gateway server and its public address, the manifest object and the manifest itself.
 * @throws {Error} When the version is not a plain release version or a fact is malformed.
 */
export function androidPublishPlan({ version, releasedAt, size, sha256 }) {
  if (typeof version !== 'string' || !RELEASE_VERSION.test(version)) throw new Error('Muse Android: the version must be a plain release version such as 0.2.0')
  if (typeof releasedAt !== 'string' || Number.isNaN(Date.parse(releasedAt))) throw new Error('Muse Android: invalid release time')
  const name = `Muse-${version}.apk`
  const key = `releases/android/${version}/${name}`
  const url = `${productionOrigin}/downloads/android/${version}/${name}`
  const manifest = downloadManifestFromBytes('android', { version, releasedAt: new Date(releasedAt).toISOString(), name, size, sha256, url })
  const contents = `${JSON.stringify(manifest, null, 2)}\n`
  return {
    apk: { key, size, sha256, contentType: 'application/vnd.android.package-archive' },
    download: { path: `${ANDROID_DOWNLOAD_ROOT}/${version}/${name}`, url },
    feed: { key: ANDROID_FEED_KEY, contents, sha256: createHash('sha256').update(contents).digest('hex'), contentType: 'application/json' },
    manifest,
  }
}

// Runs on the server under bash with the APK on standard input: $1 the download root, $2 the version, $3 the file name,
// $4 the size. An existing file is kept as it is (the public read-back then decides whether it is this APK); a new one
// appears only complete, through a hard link that cannot replace a file another writer put there first.
const INSTALL_SCRIPT = [
  'set -eu',
  'umask 022',
  'dir=$1/$2',
  'file=$dir/$3',
  'if [ -e "$file" ]; then cat >/dev/null; echo exists; exit 0; fi',
  'mkdir -p "$dir"',
  'part=$(mktemp "$dir/.$3.XXXXXX")',
  'trap "rm -f $part" EXIT',
  'cat >"$part"',
  'bytes=$(wc -c <"$part")',
  'if [ $((bytes)) -ne "$4" ]; then echo "received $((bytes)) bytes, expected $4" >&2; exit 5; fi',
  'chmod 0644 "$part"',
  'ln "$part" "$file"',
  'echo installed',
].join('\n')

/**
 * The command the server's login shell runs to receive one APK into the gateway's download folder.
 * @param {{version: string, name: string, size: number}} apk The verified version, file name and size.
 * @returns {string} One shell command line: `bash -c` with the install script in single quotes and plain-word arguments.
 */
export function gatewayInstallCommand({ version, name, size }) {
  if (!RELEASE_VERSION.test(version) || name !== `Muse-${version}.apk` || !Number.isSafeInteger(size) || size <= 0) {
    throw new Error('Muse Android: invalid APK facts for the gateway copy')
  }
  return `bash -c '${INSTALL_SCRIPT}' muse-android-download ${ANDROID_DOWNLOAD_ROOT} ${version} ${name} ${size}`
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

async function digestsOf(path) {
  const sha256 = createHash('sha256'), md5 = createHash('md5')
  for await (const chunk of createReadStream(path)) {
    sha256.update(chunk)
    md5.update(chunk)
  }
  return { sha256: sha256.digest('hex'), md5: md5.digest('hex') }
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

function publicObject(key, timeout = 1_800_000, method = 'GET') {
  return fetch(PUBLIC + '/' + key, { method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout) })
}

/**
 * The ssh destination of the server: MUSE_RELEASE_SERVER whole, else root at the address in MUSE_SERVER_HOST or in the last
 * MUSE_SERVER_HOST line of ~/.config/muse/server.env, as deploy/common/server-host.sh reads it. The address is not kept in the repository.
 * @returns {string} The destination `ssh` takes.
 * @throws {Error} When none of them is set.
 */
export function serverDestination() {
  const whole = process.env.MUSE_RELEASE_SERVER?.trim()
  if (whole) return whole
  const file = process.env.MUSE_SERVER_ENV?.trim() || join(homedir(), '.config', 'muse', 'server.env')
  let host = process.env.MUSE_SERVER_HOST?.trim()
  if (!host) {
    let text = ''
    try { text = readFileSync(file, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error } // no file: the error below says how to set the address
    host = [...text.matchAll(/^MUSE_SERVER_HOST=(.*)$/gmu)].at(-1)?.[1]?.replaceAll(/["'\s]/gu, '')
  }
  if (!host) throw new Error(`Muse Android: the server address is not set; export MUSE_SERVER_HOST=<server address>, or put the line MUSE_SERVER_HOST=<server address> in ${file}`)
  return `root@${host}`
}

/** The ssh arguments that reach the server, as deploy/console/release.sh chooses them.
 * @returns {string[]} Options and destination for `ssh`, before the remote command.
 * @throws {Error} When no master connection runs and MUSE_RELEASE_DIRECT is not 1.
 */
function serverConnection() {
  const host = serverDestination()
  const master = process.env.MUSE_RELEASE_MASTER?.trim() || join(homedir(), '.ssh', 'muse-server-control')
  try {
    execFileSync('ssh', ['-S', master, '-O', 'check', host], { stdio: 'ignore', timeout: 30_000 })
    return ['-S', master, '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', '-o', 'ProxyCommand=/usr/bin/false', host]
  } catch (error) {
    if (process.env.MUSE_RELEASE_DIRECT === '1') return ['-o', 'BatchMode=yes', host]
    throw new Error(`Muse Android: no ssh master connection at ${master}; start one, or set MUSE_RELEASE_DIRECT=1 to log in with your own key`, { cause: error })
  }
}

/** Copy the verified APK into the gateway's download folder on the server.
 * @param {string[]} connection ssh options and destination.
 * @param {string} path The verified private copy.
 * @param {{version: string, name: string, size: number}} apk The verified version, file name and size.
 * @returns {Promise<'installed'|'exists'>} Whether this run wrote the file or found one already there.
 */
async function copyToGateway(connection, path, apk) {
  const child = spawn('ssh', [...connection, gatewayInstallCommand(apk)], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 1_800_000 })
  const output = [], errors = []
  child.stdout.on('data', chunk => output.push(chunk))
  child.stderr.on('data', chunk => errors.push(chunk))
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal }))
  })
  const input = createReadStream(path)
  input.pipe(child.stdin)
  child.stdin.on('error', () => {}) // The server may stop reading early (exists); the exit status says how it ended.
  const { code, signal } = await exited
  input.destroy()
  const answer = Buffer.concat(output).toString('utf8').trim()
  if (code !== 0 || (answer !== 'installed' && answer !== 'exists')) {
    const detail = Buffer.concat(errors).toString('utf8').trim().split('\n').at(-1)?.slice(0, 200) ?? ''
    throw new Error(`Muse Android: copying the APK to the gateway failed (${signal ?? `exit ${code}`})${detail ? `: ${detail}` : ''}`)
  }
  return answer
}

/** Parse one Android manifest, as the download page and the app require it.
 * @param {Buffer} bytes The manifest file.
 * @param {string} what Which manifest, for the error.
 * @returns {{schemaVersion: 1, target: 'android', version: string, name: string, size: number, sha256: string, url: string}} The manifest.
 */
function androidManifestOf(bytes, what) {
  if (bytes.length > 16_384) throw new Error(`Muse Android: ${what} is too large`)
  let value
  try { value = JSON.parse(bytes.toString('utf8')) }
  catch (error) { throw new Error(`Muse Android: ${what} is invalid`, { cause: error }) }
  if (value?.schemaVersion !== 1 || value.target !== 'android' || typeof value.version !== 'string' || !RELEASE_VERSION.test(value.version)) {
    throw new Error(`Muse Android: ${what} is invalid`)
  }
  try { downloadManifestFromBytes('android', value) }
  catch (error) { throw new Error(`Muse Android: ${what} is invalid`, { cause: error }) }
  return value
}

/** Read the live manifest with its ETag, or null when none was published. */
async function readFeed() {
  const response = await publicObject(ANDROID_FEED_KEY, 30_000)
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
  const etag = response.headers.get('etag')
  return { value: androidManifestOf(bytes, 'the current download feed'), bytes, etag, size, sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** Compare the live manifest with the planned release.
 * @param {{apk: {size: number, sha256: string}, manifest: {version: string, name: string, url: string}}} plan The planned release.
 * @param {{value: {version: string, name: string, size: number, sha256: string, url: string}, etag: string|null, size: number, sha256: string}|null} live
 *   The live manifest as readFeed returned it.
 * @returns {{same: boolean, etag: string|null, size: number, sha256: string}|null} Whether the live manifest already names
 *   this release, with its ETag, size and digest; null when none was published.
 * @throws {Error} When a newer version is live, this version names a different APK, or the manifest has no strong ETag.
 */
function feedAgainst(plan, live) {
  if (live === null) return null
  const { value, etag, size, sha256 } = live
  const order = compareVersions(value.version, plan.manifest.version)
  if (order > 0) throw new Error('Muse Android: a newer version is already on the download page')
  const same = order === 0
  if (same && (value.version !== plan.manifest.version || value.sha256 !== plan.apk.sha256 || value.size !== plan.apk.size
    || value.name !== plan.manifest.name || value.url !== plan.manifest.url)) {
    throw new Error('Muse Android: the download feed already names a different APK for this version')
  }
  if (!same && (etag === null || !/^"[^"]+"$/u.test(etag))) throw new Error('Muse Android: the download feed has no strong ETag')
  return { same, etag, size, sha256 }
}

/** Check that phones holding the live release can update to the new APK.
 * @param {{version: string, size: number, sha256: string, url: string}} live The live manifest.
 * @param {{cert: string, versionCode: number, directory: string, env: NodeJS.ProcessEnv}} next The new APK's certificate
 *   digest and versionCode, a private folder for the download, and the build tools' environment.
 * @returns {Promise<{version: string, versionCode: number}>} The live release's version and versionCode.
 * @throws {Error} When the live APK differs from its manifest, or its certificate, package or versionCode rules out the update.
 */
async function verifyUpdatable(live, next) {
  const path = join(next.directory, `previous-${live.version}.apk`)
  const differs = () => new Error(`Muse Android: the live ${live.version} APK differs from its manifest`)
  const response = await fetch(live.url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(1_800_000) })
  if (!response.ok || !response.body) throw new Error(`Muse Android: the live ${live.version} APK could not be downloaded to compare signatures`)
  let bytes = 0
  await pipeline(Readable.fromWeb(response.body), async function* limit(source) {
    for await (const chunk of source) {
      bytes += chunk.length
      if (bytes > live.size) throw differs()
      yield chunk
    }
  }, createWriteStream(path, { flags: 'wx', mode: 0o600 }))
  if (bytes !== live.size || (await digestsOf(path)).sha256 !== live.sha256) throw differs()
  const certs = certificateDigests(execFileSync(buildTool('apksigner'), ['verify', '--print-certs', path], { encoding: 'utf8', env: next.env }))
  if (certs.length !== 1 || certs[0] !== next.cert) {
    throw new Error(`Muse Android: the APK and the live ${live.version} APK have different signing certificates; installed apps could not update to it`)
  }
  const identity = apkIdentityOf(execFileSync(buildTool('aapt2'), ['dump', 'badging', path], { encoding: 'utf8', env: next.env, maxBuffer: 64 * 1024 * 1024 }))
  if (identity?.applicationId !== androidPackage) throw new Error(`Muse Android: the live ${live.version} APK has a different application ID`)
  if (next.versionCode <= identity.versionCode) {
    throw new Error(`Muse Android: versionCode ${next.versionCode} is not above the live ${live.version}'s ${identity.versionCode}; installed apps could not update to it`)
  }
  return { version: live.version, versionCode: identity.versionCode }
}

/** TOS answers HEAD for an APK on its default domain, with the object's MD5 as ETag for a single-request upload. */
async function verifyArchived(key, md5, expectedSize) {
  const response = await publicObject(key, 30_000, 'HEAD')
  await response.body?.cancel()
  if (!response.ok || response.headers.get('content-length') !== String(expectedSize) || response.headers.get('etag') !== `"${md5}"`) {
    throw new Error('Muse Android: the archived APK differs from the verified APK')
  }
}

async function verifyPublic(key, expected, expectedSize) {
  await verifyBytes(publicObject(key), expected, expectedSize)
}

async function verifyBytes(request, expected, expectedSize) {
  const response = await request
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

function storeClient() {
  if (required('MUSE_TOS_BUCKET') !== 'muse' || required('MUSE_TOS_REGION') !== 'cn-beijing'
    || required('MUSE_TOS_S3_ENDPOINT') !== 'https://tos-s3-cn-beijing.volces.com'
    || required('MUSE_TOS_PUBLIC_BASE_URL') !== PUBLIC
    || required('MUSE_TOS_PREFIX') !== 'releases') throw new Error('Muse Android: upload destination differs from the sealed application feeds')
  const credentials = { accessKeyId: required('VOLCENGINE_ACCESS_KEY_ID'), secretAccessKey: required('VOLCENGINE_SECRET_ACCESS_KEY') }
  return new S3Client({ region: 'cn-beijing', endpoint: 'https://tos-s3-cn-beijing.volces.com', credentials,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 1 })
}

async function putFeed(client, contents, current) {
  const condition = current === null ? { IfNoneMatch: '*' } : { IfMatch: current.etag }
  try {
    await client.send(new PutObjectCommand({ Bucket: 'muse', Key: ANDROID_FEED_KEY, Body: contents, ...condition,
      ContentType: 'application/json', CacheControl: 'no-cache, max-age=0, must-revalidate' }), { abortSignal: AbortSignal.timeout(30_000) })
  } catch (error) {
    if (![409, 412].includes(error.$metadata?.httpStatusCode)) throw error
    throw new Error('Muse Android: the download feed changed. Check the current version before retrying.', { cause: error })
  }
}

/** Put back a saved manifest whose APK the gateway still serves.
 * @param {string} file The saved download.json.
 */
async function restoreFeed(file) {
  const bytes = await readFile(file)
  const saved = androidManifestOf(bytes, 'the saved download feed')
  const client = storeClient()
  try {
    await verifyBytes(fetch(saved.url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(1_800_000) }), saved.sha256, saved.size)
    const current = await readFeed()
    if (current !== null && current.bytes.equals(bytes)) {
      console.log(JSON.stringify({ stage: 'restored', version: saved.version, changed: false }))
      return
    }
    if (current !== null && (current.etag === null || !/^"[^"]+"$/u.test(current.etag))) throw new Error('Muse Android: the download feed has no strong ETag')
    await putFeed(client, bytes, current)
    await verifyPublic(ANDROID_FEED_KEY, createHash('sha256').update(bytes).digest('hex'), bytes.length)
    console.log(JSON.stringify({ stage: 'restored', version: saved.version, changed: true, replaced: current?.value.version ?? null }))
  } finally { client.destroy() }
}

/** Archive, copy and announce the verified APK.
 * @param {{client: S3Client, connection: string[]}} store The TOS client and the ssh arguments that reach the server.
 * @param {string} path The verified private copy.
 * @param {ReturnType<typeof androidPublishPlan>} plan The checked release.
 * @param {string} md5 The APK's MD5, which TOS reports as ETag.
 * @param {ReturnType<typeof feedAgainst>} current The live manifest compared with the plan; the manifest advances only from it.
 */
async function publishApk({ client, connection }, path, plan, md5, current) {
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
  await verifyArchived(plan.apk.key, md5, plan.apk.size)
  console.log(JSON.stringify({ stage: 'apk-verified', key: plan.apk.key, sha256: plan.apk.sha256, size: plan.apk.size }))
  const copied = await copyToGateway(connection, path, { version: plan.manifest.version, name: plan.manifest.name, size: plan.apk.size })
  await verifyBytes(fetch(plan.download.url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(1_800_000) }), plan.apk.sha256, plan.apk.size)
  console.log(JSON.stringify({ stage: 'download-verified', copied, url: plan.download.url }))
  const receipt = current?.same ? current : { sha256: plan.feed.sha256, size: Buffer.byteLength(plan.feed.contents) }
  if (!current?.same) await putFeed(client, plan.feed.contents, current)
  await verifyPublic(plan.feed.key, receipt.sha256, receipt.size)
  console.log(JSON.stringify({ stage: 'feed-verified', key: plan.feed.key, sha256: receipt.sha256 }))
  console.log(JSON.stringify({ stage: 'published', version: plan.manifest.version, url: plan.manifest.url }))
}

async function main() {
  const { values } = parseArgs({ options: {
    apk: { type: 'string' }, version: { type: 'string' }, 'cert-sha256': { type: 'string' },
    'released-at': { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, 'restore-feed': { type: 'string' },
  } })
  if (values['restore-feed'] !== undefined) {
    if (values.apk || values.version || values['dry-run']) throw new Error('Muse Android: --restore-feed takes no other option')
    await restoreFeed(values['restore-feed'])
    return
  }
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
    const size = (await stat(apk)).size, { sha256, md5 } = await digestsOf(apk)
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
    const client = values['dry-run'] ? null : storeClient()
    try {
      const connection = client === null ? null : serverConnection()
      const live = await readFeed()
      const current = feedAgainst(plan, live)
      if (current !== null && !current.same) {
        const previous = await verifyUpdatable(live.value, { cert: expectedCert, versionCode: identity.versionCode, directory, env })
        console.log(JSON.stringify({ stage: 'previous-verified', ...previous, certificate: 'same' }))
      }
      if (client === null) {
        console.log(JSON.stringify({ stage: 'validated', version: values.version, certificate: 'release', apk: plan.apk,
          download: plan.download, feed: { key: plan.feed.key, sha256: plan.feed.sha256 }, manifest: plan.manifest }))
        return
      }
      await publishApk({ client, connection }, apk, plan, md5, current)
    } finally { client?.destroy() }
  } finally { await rm(directory, { recursive: true, force: true }) }
}

if (import.meta.filename === process.argv[1]) {
  main().catch(error => {
    console.error(JSON.stringify({ stage: 'failed', errorName: error.name, status: error.$metadata?.httpStatusCode ?? null,
      detail: error.message.startsWith('Muse ') ? error.message : 'Upload or public verification failed; reconcile objects before retrying.' }))
    process.exitCode = 1
  })
}
