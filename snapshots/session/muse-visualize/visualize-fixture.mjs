/** Real native visualization calls in the product's default short-drama preset. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { resolvePluginResource } from '@deepseek-ai/dsh-app-boot'
import { runPluginCommand } from '@deepseek-ai/dsh-plugin-manager/operations'
import { resolvePnpmEntrypoint } from '../../../scripts/pnpm-entrypoint.mjs'
import { apply as mountPreset } from '../muse-editing-tool-catalog/editing-preset-fixture.mjs'
import { importSnapshotModule, importSnapshotPackage } from '../muse-fixture-import.mjs'

const { loadOverlayPatches } = await importSnapshotPackage('@deepseek-ai/dsh-app-boot',
  new URL('../../../apps/desktop-host/package.json', import.meta.url))
const Discovery = await importSnapshotModule(new URL('../../../packages/core/tool-discovery/src/index.ts', import.meta.url),
  new URL('../../../packages/core/tool-discovery/lib/index.js', import.meta.url))

/** Loader identity for the native visualization conversation. */
export const name = 'snapshot-muse-visualize'
/** Product preset, real Skill catalog, tool and Session services. */
export const inject = ['agentPresets', 'tools', 'systemPrompt', 'workingDirectory', 'skills', 'llm', 'agents', 'sessions', 'profileContext', 'pluginPackages', 'fs']

/**
 * Stage the runtime under the private home and retain its real file writes and result metadata.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Headless context.
 * @returns {Promise<void>} Readiness after the real tool, preset and discovery are active.
 */
export async function apply(ctx) {
  const cwd = await realpath(process.cwd())
  const layoutReceipt = process.env.DSH_VISUALIZE_FIXTURE_LAYOUT
  assert.equal(typeof layoutReceipt, 'string', 'Visualization replay requires its private layout receipt')
  const receiptRelative = relative(cwd, layoutReceipt)
  assert.ok(isAbsolute(layoutReceipt) && (isAbsolute(receiptRelative) || receiptRelative === '..' || receiptRelative.startsWith('..' + sep)),
    'Visualization layout receipt must stay outside the model workspace')
  // Keep display-path abbreviations independent of the hosted runner's account home.
  const previousHome = process.env.HOME, previousProfile = process.env.USERPROFILE
  ctx.effect(() => {
    process.env.HOME = join(dirname(layoutReceipt), 'visualize-home')
    process.env.USERPROFILE = join(dirname(layoutReceipt), 'visualize-home')
    return () => {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      if (previousProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = previousProfile
    }
  })
  const currentEvents = new Map()
  ctx.on('session/event', (session, event) => {
    if (session.header.origin === 'subagent') return
    const events = currentEvents.get(session.id) ?? []
    assert.ok(events.length < 256, 'The bounded native visualization scenario must not grow extra turns')
    events.push(event)
    currentEvents.set(session.id, events)
  })
  let entry
  if (process.env.DSH_EXAMPLE_MODE === 'lib') {
    const repository = fileURLToPath(new URL('../../../', import.meta.url))
    const source = realpathSync(process.env.MUSE_VISUALIZE_PACKAGE ?? join(repository, '.artifacts/visualize-snapshot-artifact/package'))
    const artifact = dirname(source)
    const receipt = JSON.parse(await readFile(join(artifact, 'installation.json'), 'utf8'))
    const pins = JSON.parse(await readFile(join(repository, 'third_party/plugins/sources.json'), 'utf8'))
    const sourceReceipt = JSON.parse(await readFile(join(source, 'SOURCE.json'), 'utf8'))
    assert.deepEqual(sourceReceipt.upstream, pins['dsh-visualize'])
    assert.equal(receipt.toolchainLockSha256,
      createHash('sha256').update(await readFile(join(repository, 'third_party/plugins/toolchain/pnpm-lock.yaml'))).digest('hex'))
    assert.deepEqual(receipt.packages.map(pkg => pkg.name), ['@nagi-ovo/dsh-visualize', 'react', 'loose-envify', 'js-tokens'])
    const specs = []
    for (const pkg of receipt.packages) {
      assert.equal(pkg.file, pkg.file.replaceAll('\\', '/').split('/').at(-1))
      const path = join(artifact, pkg.file)
      assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'), pkg.sha256)
      if (pkg.name === '@nagi-ovo/dsh-visualize' || pkg.name === 'react') specs.push('file:' + path)
    }
    const profile = ctx.profileContext
    const privateHome = realpathSync(join(cwd, '.dsh'))
    const profilePath = relative(privateHome, realpathSync(profile.dir))
    assert.ok(profilePath !== '..' && !profilePath.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && !isAbsolute(profilePath))
    const before = ctx.pluginPackages.resolution
    assert.ok(before)
    const pnpm = resolvePnpmEntrypoint(join(repository, 'node_modules/pnpm/package.json'))
    const operation = {
      profile: profile.name, dir: realpathSync.native(profile.dir), installAnchor: profile.installAnchor, cwd, home: profile.home,
    }
    const options = {
      command: process.execPath, args: [pnpm], execution: 'service', outputBytes: 16384,
      activateNewBundles: false,
    }
    const react = receipt.packages.find(pkg => pkg.name === 'react')
    const loose = receipt.packages.find(pkg => pkg.name === 'loose-envify')
    const tokens = receipt.packages.find(pkg => pkg.name === 'js-tokens')
    const overrides = {
      [`react@${react.version}>loose-envify`]: 'file:' + join(artifact, loose.file),
      [`loose-envify@${loose.version}>js-tokens`]: 'file:' + join(artifact, tokens.file),
    }
    const configured = await runPluginCommand(operation,
      ['config', 'set', '--location=project', '--json', 'overrides', JSON.stringify(overrides)], options)
    assert.equal(configured.exitCode, 0, configured.output)
    const configuration = parseYaml(await readFile(join(profile.dir, 'pnpm-workspace.yaml'), 'utf8'))
    assert.equal(configuration.nodeLinker, 'hoisted')
    assert.equal(configuration.autoInstallPeers, false)
    assert.deepEqual(configuration.overrides, overrides)
    const result = await runPluginCommand(operation,
      ['add', ...specs, '--offline', '--save-exact', '--config.fail-on-unknown-builds=true'], options)
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(result.timedOut, undefined)
    const lock = parseYaml(await readFile(join(profile.dir, 'pnpm-lock.yaml'), 'utf8'))
    assert.equal(Object.keys(lock.packages).length, receipt.packages.length)
    for (const pkg of Object.values(lock.packages)) assert.ok(pkg.resolution.tarball.startsWith('file:'), 'Private installation must use only the audited local archives')
    const importers = Object.entries(lock.importers).filter(([path]) => {
      const candidate = resolve(operation.dir, path)
      return existsSync(candidate) && realpathSync.native(candidate) === operation.dir
    })
    assert.equal(importers.length, 1, JSON.stringify({ directory: operation.dir, native: realpathSync.native(profile.dir), importers: Object.keys(lock.importers) }))
    assert.deepEqual(Object.keys(importers[0][1].dependencies).sort(), ['@nagi-ovo/dsh-visualize', 'react'])
    for (const pkg of Object.values(importers[0][1].dependencies)) assert.ok(pkg.specifier.startsWith('file:'))
    await ctx.pluginPackages.refresh()
    entry = resolvePluginResource('@nagi-ovo/dsh-visualize', pathToFileURL(join(profile.dir, 'package.json')).href)
    const installed = ctx.pluginPackages.packageOf('@nagi-ovo/dsh-visualize', pathToFileURL(entry).href)
    assert.ok(installed)
    assert.equal(relative(operation.dir, realpathSync.native(installed.dir)), join('node_modules', '@nagi-ovo', 'dsh-visualize'))
    assert.deepEqual(JSON.parse(await readFile(join(installed.dir, 'SOURCE.json'), 'utf8')), sourceReceipt)
    assert.deepEqual(await readFile(entry), await readFile(join(source, 'lib/index.js')))
    const peers = Object.keys(installed.manifest.peerDependencies).filter(name => name !== 'react')
    assert.equal(peers.length, 8)
    for (const name of peers) {
      const host = before.entries.find(pkg => pkg.name === name && pkg.scope === 'installation')
      assert.ok(host, name)
      const peer = ctx.pluginPackages.packageOf(name, pathToFileURL(entry).href)
      assert.ok(peer, name)
      assert.equal(realpathSync(peer.dir), realpathSync(host.packageDir), name)
      const resolved = resolvePluginResource(name, pathToFileURL(entry).href)
      const hostResolved = resolvePluginResource(name, pathToFileURL(join(host.packageDir, 'package.json')).href)
      assert.equal(realpathSync(resolved), realpathSync(hostResolved), name)
      assert.equal(await import(pathToFileURL(resolved).href), await import(pathToFileURL(hostResolved).href), name)
    }
    for (const pkg of receipt.packages) {
      const installed = ctx.pluginPackages.packageOf(pkg.name, pathToFileURL(entry).href)
      assert.ok(installed, pkg.name)
      assert.equal(installed.version, pkg.version)
      const directory = join(operation.dir, 'node_modules', pkg.name)
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
      assert.equal(manifest.name, pkg.name)
      assert.equal(manifest.version, pkg.version)
      assert.equal(realpathSync.native(directory), directory)
      const host = before.entries.find(entry => entry.name === pkg.name && entry.scope === 'installation')
      if (host !== undefined) {
        const supplied = ctx.pluginPackages.packageOf(pkg.name, pathToFileURL(host.declarer).href)
        assert.ok(supplied)
        assert.equal(realpathSync.native(supplied.dir), realpathSync.native(host.packageDir), pkg.name)
      }
      assert.equal(realpathSync.native(installed.dir), directory, pkg.name)
    }
  } else {
    const plugin = join(cwd, '.dsh', 'plugins', 'dsh-visualize')
    await mkdir(plugin, { recursive: true })
    const source = process.env.MUSE_VISUALIZE_PACKAGE
      ?? fileURLToPath(new URL('../../../third_party/plugins/dsh-visualize/', import.meta.url))
    for (const part of ['src', 'assets', 'package.json']) await cp(join(source, part), join(plugin, part), { recursive: true })
    if (process.env.MUSE_VISUALIZE_PACKAGE) await cp(join(source, 'lib'), join(plugin, 'lib'), { recursive: true })
    const manifest = JSON.parse(await readFile(join(plugin, 'package.json'), 'utf8'))
    const requireHost = createRequire(new URL('../../../apps/desktop-host/package.json', import.meta.url))
    // The private plugin lives outside the checkout, so stage its runtime Host peers.
    for (const name of ['@deepseek-ai/schemastery', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-skill']) {
      assert.ok(Object.hasOwn(manifest.peerDependencies, name))
      const target = join(plugin, 'node_modules', name)
      await mkdir(dirname(target), { recursive: true })
      await symlink(dirname(requireHost.resolve(`${name}/package.json`)), target,
        process.platform === 'win32' ? 'junction' : 'dir')
    }
    entry = join(plugin, process.env.MUSE_VISUALIZE_PACKAGE ? 'lib/index.js' : 'src/index.ts')
  }
  const selectedEntry = await realpath(entry)
  const assets = await realpath(join(dirname(dirname(selectedEntry)), 'assets'))
  await writeFile(layoutReceipt, JSON.stringify({ entry: selectedEntry, assets }) + '\n', { flag: 'wx' })
  const visualize = await import(pathToFileURL(entry).href)
  await ctx.plugin(visualize, {}).await()
  await mountPreset(ctx, { presetId: 'short-drama', hidePlatformShellTools: true })
  const row = loadOverlayPatches('visualize-residency', fileURLToPath(new URL(
    '../../../apps/desktop-host/config/desktop.cordis.patch.yml', import.meta.url,
  ))).flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'tool-discovery')
  assert.ok(row)
  // The product archived the card tool: the shipped config no longer keeps it resident, so this
  // case, which still covers the archived plugin, keeps it resident the way the product did.
  assert.ok(!row.config.alwaysLoad.includes('visualize'))
  assert.ok(!row.config.excludeFromSearch.includes('visualize'))
  // Keep this historical owner independent of other retired presentation tools.
  const resident = {
    ...row.config,
    alwaysLoad: [...row.config.alwaysLoad, 'visualize'],
    excludeFromSearch: [...row.config.excludeFromSearch, 'visualize'],
  }
  await ctx.plugin(Discovery, Discovery.Config(resident)).await()
  let requests = 0, skillRead = false, createRead = false, updateRead = false
  ctx.on('llm/stream', async function* (options, next) {
    assert.equal(options.provider, 'snapshot-visualize')
    assert.equal(options.model, 'local-fixture')
    assert.ok(options.tools.some(tool => tool.name === 'visualize'), 'Visualization must be available without search')
    assert.ok(options.tools.some(tool => tool.name === 'skill'))
    const agent = ctx.agents.get(options.sessionId)
    assert.ok(agent)
    assert.ok(ctx.agentPresets.inspectCompositions(agent.ctx).some(preset => preset.id === 'short-drama'))
    assert.ok(options.messages.some(message => message.role === 'system'
      && message.content.some(block => block.type === 'text' && block.text.includes('你是 muse-med 短剧编导 Agent'))))
    for (const message of options.messages) {
      if (message.role !== 'tool') continue
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      if (message.toolCallId === 'call_visualize_skill') {
        assert.ok(text.includes('<skill_content name="visualize">'))
        assert.ok(text.includes('dshViz'))
        skillRead = true
      }
      if (message.toolCallId === 'call_visualize_create') { assert.ok(text.includes('Rendered')); createRead = true }
      if (message.toolCallId === 'call_visualize_update') { assert.ok(text.includes('Patched'), text); updateRead = true }
    }
    requests++
    yield* next()
  })
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    const events = currentEvents.get(agent.session.id)
    assert.ok(events)
    const calls = events.filter(event => event.type === 'tool/call')
    assert.deepEqual(calls.map(event => event.data.name), ['skill', 'visualize', 'visualize'])
    const results = events.filter(event => event.type === 'tool/result')
    assert.equal(results.length, 3)
    for (const result of results) assert.equal(result.data.message.isError, false,
      result.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
    const created = results[1].data.meta
    const updated = results[2].data.meta
    assert.equal(created.kind, 'visualize')
    assert.equal(updated.kind, 'visualize')
    const createdTarget = await ctx.fs.resolve(created.path)
    const updatedTarget = await ctx.fs.resolve(updated.path)
    assert.equal(createdTarget.targetKey, updatedTarget.targetKey)
    const homePath = ctx.get('dshHomePath')
    assert.equal(typeof homePath, 'function')
    const cardPath = ctx.fs.processPath(updatedTarget)
    const privateRoot = ctx.fs.processPath(await ctx.fs.resolve(homePath('visualize', 'sessions', String(agent.session.id))))
    const within = relative(privateRoot, cardPath)
    assert.ok(within !== '' && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within),
      JSON.stringify({ path: cardPath, home: privateRoot, cwd, sessionId: agent.session.id }))
    assert.ok(created.fragment.includes('预算方案 V1'))
    assert.ok(updated.fragment.includes('预算方案 V2'))
    assert.ok(!updated.fragment.includes('预算方案 V1'))
    assert.equal(await readFile(cardPath, 'utf8'), updated.fragment)
    assert.ok(skillRead && createRead && updateRead)
    const header = events.find(event => event.type === 'request/header')
    assert.ok(header.data.header.tools.some(tool => tool.name === 'visualize'))
    await writeFile(join(cwd, 'visualization.html'), updated.fragment + '\n', { flag: 'wx' })
    await writeFile(join(cwd, 'visualize-proof.json'), JSON.stringify({
      preset: 'short-drama', requests, firstRequestIncludesVisualize: true, skillRead,
      calls: calls.map(event => event.data.name), discoveryCalls: 0,
      createdAndUpdated: true, stableCardPath: createdTarget.targetKey === updatedTarget.targetKey,
      persistedMeta: true, savedFileMatchesMeta: true, externalResources: false,
    }, null, 2) + '\n', { flag: 'wx' })
  })
  ctx.provide('snapshotVisualizeReady', { ready: true })
}
