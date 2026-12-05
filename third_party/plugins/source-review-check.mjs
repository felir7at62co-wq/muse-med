/**
 * Check that every community source pinned in sources.json, Desktop or not, still passes the source review the
 * community build applies before installing or compiling it: declared local modification hashes, the version and
 * license pins, a non-empty LICENSE, and each private overlay's reviewed file hashes and anchors. Nothing is installed
 * or built, so a changed reviewed file fails hygiene instead of a Desktop package build. The Host, vendor and pi-ai
 * version reviews stay in the build.
 *
 *   node third_party/plugins/source-review-check.mjs [--root <directory with sources.json and the sources>]
 *
 * Exits 1 and names every source whose review fails.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { reviewedHostVersion } from './compatibility/host-runtime.mjs'
import { stageReviewedCommunitySource } from './source-review.mjs'

const { values } = parseArgs({ options: { root: { type: 'string' } } })
const sourceRoot = resolve(values.root ?? import.meta.dirname)
const pins = JSON.parse(readFileSync(join(sourceRoot, 'sources.json'), 'utf8'))
const failures = []
for (const [name, pin] of Object.entries(pins)) {
  const staging = mkdtempSync(join(tmpdir(), 'community-source-review-'))
  try {
    stageReviewedCommunitySource({ sourceRoot, name, pin, directory: join(staging, 'package'), hostVersion: reviewedHostVersion })
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
if (failures.length > 0) {
  console.error(`community source review: ${failures.length} source(s) changed without a review update; see third_party/plugins/README.md#build\n${failures.map(failure => `  ${failure}`).join('\n')}`)
  process.exitCode = 1
} else {
  console.log(`community source review: ${Object.keys(pins).length} sources match their reviews`)
}
