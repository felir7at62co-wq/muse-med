/** Offline Android SDK, object store and gateway server for the publisher process regression. */
import assert from 'node:assert/strict'
import { spawn as spawnProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const { ANDROID_FIXTURE } = process.env
const {
  objects, server, apk, packageName, version, code, gateway, cert, replacement, advancedFeed, masterDown, previousCert, previousCode, previousPackage,
} = JSON.parse(ANDROID_FIXTURE)
const { versionCode } = createRequire(import.meta.url)('../../../../third_party/muse-android/mobile/app.config.js')
const feedKey = 'releases/feeds/android/download.json'
const downloadRoot = '/srv/muse-downloads/android'
// TOS gives a single-request upload its MD5 as ETag.
const etag = bytes => `"${createHash('md5').update(bytes).digest('hex')}"`
const missingIsNull = error => {
  if (error.code === 'ENOENT') return null
  throw error
}

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/publish-muse-android.mjs') && ['node:child_process', '@aws-sdk/client-s3'].includes(specifier)) {
      return { url: import.meta.url, shortCircuit: true }
    }
    return next(specifier, context)
  },
})

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input)
  if (url.origin === 'https://muse.aigc-pipeline.cn') {
    assert.ok(url.pathname.startsWith('/downloads/android/'))
    const bytes = await readFile(join(server, url.pathname.slice('/downloads/android/'.length))).catch(missingIsNull)
    return bytes ? new Response(bytes) : new Response('missing', { status: 404 })
  }
  assert.equal(url.origin, 'https://muse.tos-cn-beijing.volces.com')
  const bytes = await readFile(join(objects, url.pathname.slice(1))).catch(missingIsNull)
  if (!bytes) return new Response(init.method === 'HEAD' ? null : 'missing', { status: 404 })
  if (init.method === 'HEAD') return new Response(null, { headers: { etag: etag(bytes), 'content-length': String(bytes.length) } })
  // TOS refuses to serve an APK on its own domain.
  if (url.pathname.endsWith('.apk')) return new Response('ApkDownloadForbidden', { status: 400 })
  return new Response(bytes, { headers: { etag: etag(bytes) } })
}

/** Run the publisher's remote command locally, with the server's download folder moved into the fixture. */
export function spawn(command, args, options) {
  assert.equal(command, 'ssh')
  assert.deepEqual(args.slice(0, -1), ['-S', join(homedir(), '.ssh', 'muse-server-control'), '-o', 'ControlMaster=no', '-o', 'BatchMode=yes',
    '-o', 'ProxyCommand=/usr/bin/false', 'root@118.196.56.250'])
  const remote = args.at(-1)
  assert.ok(remote.includes(` ${downloadRoot} `))
  const serverPath = process.platform === 'win32' ? server.replaceAll('\\', '/') : server
  const quoted = "'" + serverPath.replaceAll("'", "'\\''") + "'"
  const script = remote.replace(` ${downloadRoot} `, ` ${quoted} `)
  return spawnProcess(process.env.MUSE_ANDROID_FIXTURE_BASH ?? '/bin/bash', ['-c', script], {
    ...options, env: { SystemRoot: process.env.SystemRoot, PATH: '/usr/bin:/bin' },
  })
}

/**
 * Run the simulated APK inspection commands, optionally replacing the operator's original path mid-inspection. The live
 * release's APK, downloaded as previous-<version>.apk, has that version's versionCode unless the test overrides it.
 */
export function execFileSync(tool, args) {
  if (tool === 'ssh') {
    assert.deepEqual(args.slice(2), ['-O', 'check', 'root@118.196.56.250'])
    if (masterDown) throw Object.assign(new Error('Control socket connect: No such file or directory'), { status: 255 })
    return ''
  }
  assert.ok(statSync(args.at(-1)).isFile())
  const previous = /^previous-(.+)\.apk$/u.exec(basename(args.at(-1)))?.[1]
  if (basename(tool) === 'apksigner') {
    assert.deepEqual(args.slice(0, -1), ['verify', '--print-certs'])
    if (replacement) writeFileSync(apk, replacement)
    return `Signer #1 certificate SHA-256 digest: ${previous ? previousCert ?? cert : cert}\n`
  }
  assert.equal(basename(tool), 'aapt2')
  if (args[1] === 'badging' && previous) {
    return `package: name='${previousPackage ?? packageName}' versionCode='${previousCode ?? versionCode(previous)}' versionName='${previous}'`
  }
  if (args[1] === 'badging') return `package: name='${packageName}' versionCode='${code}' versionName='${version}'`
  assert.deepEqual(args.slice(0, -1), ['dump', 'xmltree', '--file', 'AndroidManifest.xml'])
  return gateway ? [
    '  E: manifest',
    '    E: application',
    '      E: meta-data',
    '        A: http://schemas.android.com/apk/res/android:name(0x01010003)="cn.aigcpipeline.muse.GATEWAY_ORIGIN"',
    `        A: http://schemas.android.com/apk/res/android:value(0x01010024)="${gateway}"`,
  ].join('\n') : '  E: manifest\n    E: application\n'
}

/** Offline put request with the S3 input passed through unchanged. */
export class PutObjectCommand {
  constructor(input) { this.input = input }
}

/** Local files give public reads and conditional writes a shared view of the synthetic store. */
export class S3Client {
  /** Apply preconditions before writing the supplied bytes. */
  async send({ input: { Bucket, Key, Body, IfNoneMatch, IfMatch } }) {
    assert.equal(Bucket, 'muse')
    assert.ok(Key.startsWith('releases/'))
    const path = join(objects, Key)
    await mkdir(dirname(path), { recursive: true })
    if (Key === feedKey && advancedFeed) await writeFile(path, advancedFeed)
    const exists = await readFile(path).catch(missingIsNull)
    if ((IfNoneMatch === '*' && exists) || (IfMatch && (!exists || etag(exists) !== IfMatch))) {
      throw Object.assign(Error('Fixture precondition failed'), { $metadata: { httpStatusCode: 412 } })
    }
    const chunks = []
    if (typeof Body === 'string' || Buffer.isBuffer(Body)) chunks.push(Buffer.from(Body))
    else for await (const chunk of Body) chunks.push(chunk)
    await writeFile(path, Buffer.concat(chunks))
  }
  /** The fixture has no socket to close. */
  destroy() {}
}
