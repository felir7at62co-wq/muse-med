/** Offline Android SDK and object store for the publisher process regression. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { basename, dirname, join } from 'node:path'

const { ANDROID_FIXTURE } = process.env
const { objects, apk, packageName, version, code, gateway, cert, replacement, advancedFeed } = JSON.parse(ANDROID_FIXTURE)
const feedKey = 'releases/feeds/android/download.json'
const etag = bytes => `"${createHash('sha256').update(bytes).digest('hex')}"`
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

globalThis.fetch = async input => {
  const url = new URL(input)
  assert.equal(url.origin, 'https://muse.tos-cn-beijing.volces.com')
  const bytes = await readFile(join(objects, url.pathname.slice(1))).catch(missingIsNull)
  return bytes ? new Response(bytes, { headers: { etag: etag(bytes) } }) : new Response('missing', { status: 404 })
}

/** Run the simulated APK inspection commands, optionally replacing the operator's original path mid-inspection. */
export function execFileSync(tool, args) {
  assert.ok(statSync(args.at(-1)).isFile())
  if (basename(tool) === 'apksigner') {
    assert.deepEqual(args.slice(0, -1), ['verify', '--print-certs'])
    if (replacement) writeFileSync(apk, replacement)
    return `Signer #1 certificate SHA-256 digest: ${cert}\n`
  }
  assert.equal(basename(tool), 'aapt2')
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
    if (typeof Body === 'string') chunks.push(Buffer.from(Body))
    else for await (const chunk of Body) chunks.push(chunk)
    await writeFile(path, Buffer.concat(chunks))
  }
  /** The fixture has no socket to close. */
  destroy() {}
}
