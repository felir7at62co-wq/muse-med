/**
 * Upload the download page's promotional videos to the public object store, where the page plays them from.
 *
 * Videos never ship in the page's static files or in git; each goes to `site/promo/muse-<version>.mp4` in the public
 * bucket. The access key is read only from this process's environment. An object that already exists is never replaced
 * unless asked, and every upload is read back from the public address and compared byte for byte by size and SHA-256.
 *
 * Usage: node apps/desktop/scripts/publish-muse-promo-videos.mjs --video 1.2.2=<file> --video 1.2.9=<file> [--dry-run] [--replace]
 */
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const PUBLIC = 'https://muse.tos-cn-beijing.volces.com'
const BUCKET = 'muse'
/** Same naming as the page's promo list in apps/muse-download-web/src/promos.ts. */
const promoKey = version => `site/promo/muse-${version}.mp4`
/** Largest video accepted; the page's videos are a few megabytes. */
const MAX_BYTES = 64 * 1024 * 1024

const { values } = parseArgs({ options: {
  video: { type: 'string', multiple: true },
  'dry-run': { type: 'boolean', default: false },
  replace: { type: 'boolean', default: false },
} })

function required(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Muse promo videos: ${name} must be set in this terminal's environment`)
  return value
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** One `--video <version>=<file>` argument, read and checked to be an MP4 the page can play. */
async function videoOf(argument) {
  const at = argument.indexOf('=')
  const version = argument.slice(0, at), file = argument.slice(at + 1)
  if (at < 1 || !/^\d+\.\d+\.\d+$/u.test(version) || file === '') throw new Error('Muse promo videos: write --video <version>=<file>, e.g. 1.2.2=./muse-1.2.2.mp4')
  const details = await stat(file)
  if (!details.isFile() || details.size < 1 || details.size > MAX_BYTES) throw new Error(`Muse promo videos: ${file} is not a video file under 64 MiB`)
  const bytes = await readFile(file)
  // An ISO MP4 starts with an ftyp box; anything else would not play on the page.
  if (bytes.subarray(4, 8).toString('latin1') !== 'ftyp') throw new Error(`Muse promo videos: ${file} is not an MP4`)
  return { version, file, key: promoKey(version), bytes, size: bytes.byteLength, sha256: sha256(bytes) }
}

async function main() {
  if (!values.video?.length) throw new Error('Muse promo videos: name at least one --video <version>=<file>')
  const videos = []
  for (const argument of values.video) videos.push(await videoOf(argument))
  if (new Set(videos.map(video => video.key)).size !== videos.length) throw new Error('Muse promo videos: a version is named twice')
  for (const video of videos) {
    console.log(JSON.stringify({ stage: 'checked', version: video.version, key: video.key, size: video.size, sha256: video.sha256, url: `${PUBLIC}/${video.key}` }))
  }
  if (values['dry-run']) {
    console.log(JSON.stringify({ stage: 'dry-run', keys: videos.map(video => video.key) }))
    return
  }
  const client = new S3Client({ region: 'cn-beijing', endpoint: 'https://tos-s3-cn-beijing.volces.com',
    credentials: { accessKeyId: required('VOLCENGINE_ACCESS_KEY_ID'), secretAccessKey: required('VOLCENGINE_SECRET_ACCESS_KEY') },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 1 })
  try {
    for (const video of videos) {
      try {
        await client.send(new PutObjectCommand({ Bucket: BUCKET, Key: video.key, Body: video.bytes, ContentType: 'video/mp4',
          CacheControl: 'public, max-age=31536000, immutable', ...(values.replace ? {} : { IfNoneMatch: '*' }) }),
        { abortSignal: AbortSignal.timeout(300_000) })
      } catch (error) {
        const status = error.$metadata?.httpStatusCode
        if (!values.replace && (status === 412 || status === 409)) {
          console.log(JSON.stringify({ stage: 'exists', key: video.key, note: 'kept; pass --replace to overwrite' }))
          continue
        }
        throw error
      }
      const readBack = await fetch(`${PUBLIC}/${video.key}`, { cache: 'no-store' })
      if (!readBack.ok) throw new Error(`Muse promo videos: ${video.key} is not public after the upload`)
      const written = new Uint8Array(await readBack.arrayBuffer())
      if (written.byteLength !== video.size || sha256(written) !== video.sha256) throw new Error(`Muse promo videos: the public ${video.key} differs from ${video.file}`)
      console.log(JSON.stringify({ stage: 'written', key: video.key, url: `${PUBLIC}/${video.key}`, type: readBack.headers.get('content-type') }))
    }
    console.log(JSON.stringify({ stage: 'done', keys: videos.map(video => video.key) }))
  } finally { client.destroy() }
}

main().catch(error => {
  console.error(JSON.stringify({ stage: 'failed', detail: String(error?.message ?? error).slice(0, 300) }))
  process.exitCode = 1
})
