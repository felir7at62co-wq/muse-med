/** Stage one pinned community source and apply its reviewed private overlay before anything compiles. */
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyBridgeDesktopCompatibility } from './compatibility/bridge-desktop.mjs'
import { applyCodexModelVisibility } from './compatibility/codex-model-visibility.mjs'
import { applyCodexPiAiCompatibility } from './compatibility/codex-pi-ai.mjs'
import { applyDeepViewHostCompatibility } from './compatibility/deep-view-host.mjs'
import { applyFeishuDesktopCompatibility } from './compatibility/feishu-desktop.mjs'
import { applyHongguoHostCompatibility } from './compatibility/hongguo-host.mjs'
import { applyImDesktopCompatibility } from './compatibility/im-desktop.mjs'
import { applyMcpDesktopCompatibility } from './compatibility/mcp-desktop.mjs'
import { applyMuseBotDesktopCompatibility } from './compatibility/muse-bot-desktop.mjs'
import { applySubscriptionsDesktopCompatibility } from './compatibility/subscriptions-desktop.mjs'
import { assertCommunitySourceIntegrity } from './source-integrity.mjs'

/** Adapt the retained Codex subagent runtime to the reviewed Host version and unpacked native CLI files. */
function applyCodexRuntimeOverlay(directory, hostVersion) {
  const runtimePath = join(directory, 'src/subagent-runtime.js')
  let runtime = readFileSync(runtimePath, 'utf8')
  for (const [before, after] of [
    ["export const SUBAGENT_RUNTIME_VERSION = '0.1.5-rc.3'", `export const SUBAGENT_RUNTIME_VERSION = '${hostVersion}'`],
    ["const SUPPORTED_RUNTIME_VERSIONS = new Set(['0.1.5-rc.2', SUBAGENT_RUNTIME_VERSION])", 'const SUPPORTED_RUNTIME_VERSIONS = new Set([SUBAGENT_RUNTIME_VERSION])'],
    ["const codexManifestPath = providerRequire.resolve('@openai/codex/package.json')", "const codexManifestPath = codexFilesystemPath(providerRequire.resolve('@openai/codex/package.json'))"],
  ]) {
    if (runtime.split(before).length !== 2) throw new Error('community plugins: Codex runtime overlay needs source review')
    runtime = runtime.replace(before, after)
  }
  writeFileSync(runtimePath, runtime + String.raw`
// Native CLI files are unpacked together; resolve the manifest before its bin.
export function codexFilesystemPath(value) {
  return value.replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2')
}
`)
}

/** Private overlays by source name; each rejects retained source that no longer matches its review. */
const overlays = {
  'dsh-bridge': applyBridgeDesktopCompatibility,
  'dsh-feishu': applyFeishuDesktopCompatibility,
  'dsh-im': applyImDesktopCompatibility,
  'ds-bot': applyMuseBotDesktopCompatibility,
  'dsh-skill-mcp-panel': applyMcpDesktopCompatibility,
  'deep-view': applyDeepViewHostCompatibility,
  'muse-hongguo-search': applyHongguoHostCompatibility,
  'dsh-plugin-subscriptions': applySubscriptionsDesktopCompatibility,
  'dsh-codex-subscription': (directory, hostVersion) => {
    applyCodexPiAiCompatibility(directory)
    applyCodexModelVisibility(directory)
    applyCodexRuntimeOverlay(directory, hostVersion)
  },
}

/**
 * Copy one retained community source into a staging directory and apply its reviewed private overlay. Every check the
 * community build makes on retained source runs here, before installation or compilation, so a hygiene gate can run
 * the same checks without building.
 * @param {{ sourceRoot: string, name: string, pin: { version: string, license: string }, directory: string, hostVersion: string }} source
 *   Directory holding the retained sources, the source's name and sources.json entry, a staging directory that does
 *   not exist yet, and the Harness version the overlays target.
 * @returns {void}
 * @throws {Error} The first failed review: a changed reviewed file, a local modification, a version or license that
 *   disagrees with sources.json, an empty license, or a moved overlay anchor.
 */
export function stageReviewedCommunitySource({ sourceRoot, name, pin, directory, hostVersion }) {
  assertCommunitySourceIntegrity(join(sourceRoot, name), pin)
  // dsh-bridge ships its committed lib/; every other source compiles lib/ in staging.
  const excluded = name === 'dsh-bridge' ? /(?:^|[\\/])(?:node_modules|\.git)(?:[\\/]|$)/u : /(?:^|[\\/])(?:node_modules|lib|\.git)(?:[\\/]|$)/u
  cpSync(join(sourceRoot, name), directory, { recursive: true, filter: path => !excluded.test(path) })
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  if (manifest.version !== pin.version || manifest.license !== pin.license) throw new Error(`community plugins: ${name} disagrees with sources.json`)
  if (!readFileSync(join(directory, 'LICENSE'), 'utf8').trim()) throw new Error(`community plugins: ${name} has no license`)
  overlays[name]?.(directory, hostVersion)
}
