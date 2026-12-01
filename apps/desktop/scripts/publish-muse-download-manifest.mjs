/**
 * Write the download page's manifest for releases published before it existed.
 *
 * The release publish step writes `download.json` beside each update feed; this command backfills that file by reading
 * the public feed, downloading the installer it names, and checking the bytes against the feed's SHA-512 before it
 * records a SHA-256. It never rewrites an existing manifest unless asked, so re-running is safe.
 */
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { downloadManifestFromBytes, readInstaller } from './muse-download-manifest.mjs'

const PUBLIC = 'https://muse.tos-cn-beijing.volces.com'
const BUCKET = 'muse'
const PREFIX = 'releases'
const FEED = { 'mac-arm64': 'latest-mac.yml', 'win-x64': 'latest.yml' }

const { values } = parseArgs({ options: {
  target: { type: 'string', multiple: true },
  'dry-run': { type: 'boolean', default: false },
  replace: { type: 'boolean', default: false },
} })

function required(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Muse download manifest: ${name} must be configured privately`)
  return value
}

async function main() {
  const targets = values.target?.length ? values.target : Object.keys(FEED)
  for (const target of targets) {
    if (!Object.hasOwn(FEED, target)) throw new Error('Muse download manifest: unknown target')
  }
  const facts = []
  for (const target of targets) {
    const installer = await readInstaller(target)
    const manifest = downloadManifestFromBytes(target, installer)
    facts.push({ target, manifest, contents: `${JSON.stringify(manifest, null, 2)}\n` })
    console.log(JSON.stringify({ stage: 'verified', target, version: manifest.version, name: manifest.name, size: manifest.size, sha256: manifest.sha256 }))
  }
  if (values['dry-run']) {
    console.log(JSON.stringify({ stage: 'dry-run', targets: facts.map(fact => fact.target) }))
    return
  }
  const client = new S3Client({ region: 'cn-beijing', endpoint: 'https://tos-s3-cn-beijing.volces.com',
    credentials: { accessKeyId: required('VOLCENGINE_ACCESS_KEY_ID'), secretAccessKey: required('VOLCENGINE_SECRET_ACCESS_KEY') },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 1 })
  try {
    for (const fact of facts) {
      const key = `${PREFIX}/feeds/${fact.target}/download.json`
      try {
        await client.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: fact.contents,
          ContentType: 'application/json; charset=utf-8', CacheControl: 'no-cache, max-age=0, must-revalidate',
          ...(values.replace ? {} : { IfNoneMatch: '*' }) }),
        { abortSignal: AbortSignal.timeout(30000) })
      } catch (error) {
        const status = error.$metadata?.httpStatusCode
        if (!values.replace && status === 412) { console.log(JSON.stringify({ stage: 'exists', key })); continue }
        if (!values.replace && status === 409) { console.log(JSON.stringify({ stage: 'exists', key })); continue }
        throw error
      }
      const readBack = await fetch(`${PUBLIC}/${key}`, { cache: 'no-store' })
      if (!readBack.ok) throw new Error('Muse download manifest: the written manifest is not public')
      const written = await readBack.text()
      if (written !== fact.contents) throw new Error('Muse download manifest: the public manifest differs from the verified one')
      console.log(JSON.stringify({ stage: 'written', key, version: fact.manifest.version }))
    }
    console.log(JSON.stringify({ stage: 'done', targets: facts.map(fact => fact.target) }))
  } finally { client.destroy() }
}

main().catch(error => {
  console.error(JSON.stringify({ stage: 'failed', detail: String(error?.message ?? error).slice(0, 200) }))
  process.exitCode = 1
})
