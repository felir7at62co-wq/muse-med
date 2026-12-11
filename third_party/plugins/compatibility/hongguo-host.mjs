/** Qualify reviewed public metadata sources and their current Host peer. */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { reviewedHostVersion } from './host-runtime.mjs'

const sourceFilesSha256 = '830e2dbd55b5b4ad5ca1763dfced04af4603281ff1c950726f8bf2303d80188d'
const sourceBytes = readFileSync(new URL('./hongguo-source-files.json', import.meta.url))
if (createHash('sha256').update(sourceBytes).digest('hex') !== sourceFilesSha256) throw new Error('community plugins: Hongguo source inventory requires review')
const sourceFiles = JSON.parse(sourceBytes.toString('utf8'))

/** Metadata included in the artifact's SOURCE.json. */
export const hongguoHostCompatibility = {
  hostToolApiVersion: reviewedHostVersion, sourceFilesSha256,
  activation: 'scoped creative presets; disabled global entry',
  tools: ['hongguo_search', 'hongguo_detail', 'hongguo_rankings', 'hongguo_collections'],
  credentialsRequired: false,
  localChanges: ['retain ranking cards with unknown metrics', 'preserve multi-metric observations and field coverage',
    'preserve unsupported rendered metric text without numeric substring extraction',
    'read the current official public keyword JSON without credentials or client signatures',
    'an unavailable keyword search names the ranking and collection tools that still find a seriesId',
    'the keyword search may run beside other tool calls, still one request at a time, within searchTimeoutMs',
    'read streamed loader values from r scripts; the detail page waits only for the fields it reads',
    'an official refusal names its status, HTTP 444 as the site not answering this server, and downloads that need no site search',
    'the keyword search answers from the Hongguo download engine App search when that plugin runs; the official site is the fallback, with the reason',
    'the detail accessNote states the website open-episode count without claiming downloads are previews'],
}

/**
 * Validate all retained files and bind the staged manifest to the tested Host tools.
 * @param {string} directory Private source staging directory.
 * @returns {void}
 */
export function applyHongguoHostCompatibility(directory) {
  for (const [path, hash] of Object.entries(sourceFiles)) {
    if (createHash('sha256').update(readFileSync(join(directory, path))).digest('hex') !== hash) {
      throw new Error(`community plugins: Hongguo ${path} requires source review`)
    }
  }
  const manifestPath = join(directory, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.peerDependencies['@deepseek-ai/dsh-tools'] = hongguoHostCompatibility.hostToolApiVersion
  manifest.files = [...new Set([...manifest.files, 'RECOVERY.md'])]
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(directory, 'cordis.patch.yml'), '# Creative presets activate this provider in their own scope.\n- insert:\n    - id: muse-hongguo-search\n      name: muse-hongguo-search\n      disabled: true\n')
}
