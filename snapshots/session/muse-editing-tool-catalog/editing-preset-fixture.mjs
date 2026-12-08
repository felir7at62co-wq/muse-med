/** Mount the real product preset without an automatic Muse account MCP sidecar. */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { importSnapshotModule, importSnapshotPackage } from '../muse-fixture-import.mjs'
import { stageSourceMusePlugins } from './source-plugin-layout.mjs'

const [{ Service }, { PERSONA_SUFFIX_SECTION }, { default: NativePreset }, CharacterLibrary, CharacterLibraryTos] = await Promise.all([
  importSnapshotPackage('@deepseek-ai/cordis', new URL('../../../apps/desktop-host/package.json', import.meta.url)),
  importSnapshotPackage('@deepseek-ai/dsh-system-prompt', new URL('../../../packages/mcp/mcp-client/package.json', import.meta.url)),
  importSnapshotModule(new URL('../../../apps/desktop-host/src/native-preset.ts', import.meta.url),
    new URL('../../../apps/desktop-host/lib/native-preset.js', import.meta.url)),
  importSnapshotModule(new URL('../../../packages/drama/character-library/src/index.ts', import.meta.url),
    new URL('../../../packages/drama/character-library/lib/index.js', import.meta.url)),
  importSnapshotModule(new URL('../../../packages/drama/character-library-tos/src/index.ts', import.meta.url),
    new URL('../../../packages/drama/character-library-tos/lib/index.js', import.meta.url)),
])

export const name = 'snapshot-editing-preset'
export const inject = ['agentPresets', 'tools', 'systemPrompt', 'workingDirectory']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Snapshot composition.
 * @param config - Product preset id, shell visibility, clock recording and optional historical source diagnostics.
 */
export async function apply(ctx, config) {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) throw new Error('Product snapshot requires workingDirectory')
  const requestedPreset = config.presetId ?? 'editing'
  const presetId = requestedPreset === 'editing' ? 'short-drama' : requestedPreset
  let productBaseUrl
  let productPresetDirectory
  await ctx.effect(async () => {
    // Native package lookup and inventory both read the retained source manifest.
    const anchor = await mkdtemp(fileURLToPath(new URL('../../../apps/desktop-host/.snapshot-hongguo-', import.meta.url)))
    try {
      const desktopHost = '@deepseek-ai/dsh-desktop-host'
      const hostDirectory = fileURLToPath(new URL('../../../apps/desktop-host/', import.meta.url))
      const self = join(anchor, 'node_modules', desktopHost)
      const linkType = process.platform === 'win32' ? 'junction' : 'dir'
      await mkdir(dirname(self), { recursive: true })
      await symlink(hostDirectory, self, linkType)
      const linked = new Set([desktopHost])
      for (const manifestUrl of [new URL('../../../apps/cli/package.json', import.meta.url),
        new URL('../../../apps/desktop-host/package.json', import.meta.url),
        new URL('../../../packages/jobs/jobs/package.json', import.meta.url)]) {
        const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'))
        const requireOwner = createRequire(manifestUrl)
        for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
          if (!name.startsWith('@deepseek-ai/dsh') || linked.has(name)) continue
          await mkdir(join(anchor, 'node_modules', '@deepseek-ai'), { recursive: true })
          await symlink(dirname(requireOwner.resolve(`${name}/package.json`)), join(anchor, 'node_modules', name), linkType)
          linked.add(name)
        }
      }
      await stageSourceMusePlugins(fileURLToPath(new URL('../../../third_party/plugins/', import.meta.url)), join(anchor, 'node_modules'))
      await writeFile(join(anchor, 'package.json'), '{"name":"snapshot-editing-resolution","version":"0.0.0","type":"module"}\n')
      productBaseUrl = pathToFileURL(join(anchor, 'package.json')).href
      productPresetDirectory = join(anchor, presetId)
      await mkdir(productPresetDirectory)
      const sourceDirectory = new URL(`../../../apps/desktop-host/presets/${presetId}/`, import.meta.url)
      let source = (await readFile(new URL('agent.cordis.yml', sourceDirectory), 'utf8')).replaceAll('\r\n', '\n')
      source = source.replace("'@deepseek-ai/dsh-desktop-host/delegation-policy'",
        JSON.stringify(new URL('./delegation-policy.mjs', import.meta.url).href))
      source = source.replace("'@deepseek-ai/dsh-desktop-host/file-history'",
        JSON.stringify(new URL('./file-history.mjs', import.meta.url).href))
      if (presetId === 'short-drama') {
        source = source.replace("'@deepseek-ai/dsh-desktop-host/short-drama-guidance'",
          JSON.stringify(new URL('../muse-short-drama-draft-ending/short-drama-guidance.mjs', import.meta.url).href))
        source = source.replace("'@deepseek-ai/dsh-desktop-host/editing-policy'",
          JSON.stringify(new URL('./editing-policy.mjs', import.meta.url).href))
        source = source.replace("'@deepseek-ai/dsh-desktop-host/manuscript-source-review'",
          JSON.stringify(new URL('./manuscript-source-review.mjs', import.meta.url).href))
      }
      if (presetId === 'creation') {
        for (const entry of ['creation-policy', 'creation-skills']) {
          source = source.replace(`'@deepseek-ai/dsh-desktop-host/${entry}'`,
            JSON.stringify(new URL(`../muse-creation-ptc/${entry}.mjs`, import.meta.url).href))
        }
      }
      if (config.optionalSourceDiagnostics === true) {
        if (presetId !== 'creation') throw new Error('Optional source diagnostics require the PTC fixture')
        // Historical source-project cases opt in without restoring the retired product tool policy.
        source = source.replace(/- id: creation-policy\n  name: [^\n]+\n/u,
          "- id: optional-source-project\n  name: '@deepseek-ai/dsh-screenplay-project'\n  config:\n    reviewMode: advisory\n    refinementMode: source-preserving-v1\n    storyFaithfulMode: story-faithful-v2\n")
      }
      if (presetId === 'short-drama') {
        source = source.replace("'@deepseek-ai/dsh-desktop-host/short-drama-guidance'",
          JSON.stringify(new URL('../muse-short-drama-draft-ending/short-drama-guidance.mjs', import.meta.url).href))
      }
      const clockRow = "- id: time-context\n  name: '@deepseek-ai/dsh-time-context'\n"
      if (!source.includes(clockRow) || source.indexOf(clockRow) !== source.lastIndexOf(clockRow)) {
        throw new Error(`The source ${presetId} preset must declare one request clock`)
      }
      // This catalog recording predates clock messages; the clock recording keeps the current preset contribution.
      await writeFile(join(productPresetDirectory, 'agent.cordis.yml'), config.keepClock === true
        ? source.replace(clockRow, `${clockRow}  config:\n    timeZone: UTC\n`)
        : source.replace(clockRow, `${clockRow}  disabled: true\n`))
      await writeFile(join(productPresetDirectory, 'preset.yml'), await readFile(new URL('preset.yml', sourceDirectory)))
    } catch (error) {
      await rm(anchor, { recursive: true, force: true })
      throw error
    }
    return () => rm(anchor, { recursive: true, force: true })
  }, 'snapshot-hongguo-source-resolver')
  class SnapshotAccount extends Service { constructor(ctx) { super(ctx, 'museAccount') } }
  await ctx.plugin(SnapshotAccount)
  class SnapshotLvpaopaoBridge extends Service {
    constructor(ctx) { super(ctx, 'lvpaopaoBridge') }
    async request() { throw new Error('Native Lvpaopao requests are unavailable in catalog snapshots') }
    async resolveConfiguration() { throw new Error('Native Lvpaopao configuration is unavailable in catalog snapshots') }
  }
  await ctx.plugin(SnapshotLvpaopaoBridge)
  await ctx.plugin(CharacterLibraryTos, CharacterLibraryTos.Config({})).await()
  await ctx.plugin(CharacterLibrary.default).await()
  const productCtx = ctx.extend({baseUrl: productBaseUrl})
  await productCtx.plugin(NativePreset, {
    id: presetId,
    directory: productPresetDirectory,
  })
  ctx.on('agent/created', async ({ agent }) => {
    await ctx.agentPresets.mount(agent.ctx, requestedPreset)
    // Legacy presets need a path delimiter for stable workspace normalization.
    if (presetId !== 'short-drama') {
      agent.ctx.effect(() => agent.ctx.systemPrompt.section({
        name: PERSONA_SUFFIX_SECTION,
        order: agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),
        text: () => `当前工作目录是 ${workingDirectory.get(agent.session)} 。`,
        interpolate: false,
      }))
    }
    if (config.hidePlatformShellTools === true) {
      agent.ctx.effect(() => agent.ctx.tools.restrict({ futureDeny: ['bash', 'pwsh'] }))
      for (const [name, order] of [
        ['tool:bash', 'TOOL_BASH'],
        ['tool:pwsh', 'TOOL_PWSH'],
      ]) {
        agent.ctx.effect(() => agent.ctx.systemPrompt.section({
          name,
          order: agent.ctx.systemPrompt.getSectionOrder(order),
          text: '',
        }))
      }
    }
  })
}
