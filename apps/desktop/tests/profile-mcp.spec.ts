/** Shared MCP resource ownership and independent Bot profile composition. */

import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, cpSync } from 'node:fs'
import { c } from 'tar'
import { prepareDevelopmentProject } from '../scripts/development-project.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { composeEntries, loadOverlayPatches, loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { archiveDesktopUi, desktopProductPatches } from '../../desktop-host/src/index.ts'
import { DESKTOP_PROFILE_BUNDLES } from '../src/desktop-profile-upgrade.ts'
import { createPluginProfile } from '../src/project-manager.ts'

it.each(['desktop', 'cloud-bot'] as const)('retains shared resources and one drama budget namespace for %s', (composition) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-desktop-profile-mcp-'))
  try {
    const cloud = composition === 'cloud-bot'
    const botBundles = cloud ? ['deep-view', '@nagi-ovo/dsh-visualize', 'ds-bot'] : ['deep-view', 'ds-bot']
    const profileDir = join(home, 'profiles', 'desktop')
    if (!cloud) createPluginProfile(profileDir)
    const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))
    const sourceRoot = join(repositoryRoot, 'third_party', 'plugins')
    const pins = JSON.parse(readFileSync(join(sourceRoot, 'sources.json'), 'utf8')) as Record<string, { version: string; desktop?: boolean }>
    const version = (JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as { version: string }).version
    const artifacts = join(home, 'artifacts')
    mkdirSync(artifacts)
    for (const [directory, pin] of Object.entries({ ...pins, ...JSON.parse(readFileSync(join(sourceRoot, 'owned-downloads.json'), 'utf8')) as Record<string, { version: string; desktop?: boolean }> })) {
      if (pin.desktop === false && !(cloud && ['deep-view', 'dsh-visualize', 'ds-bot'].includes(directory))) continue
      const source = join(sourceRoot, directory)
      const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as { name: string; version: string; main: string; dependencies?: Record<string, string>; engines?: Record<string, string>; dsh?: { bundle?: { patch: string } } }
      const fixture = join(home, directory)
      const pkg = join(fixture, 'package')
      mkdirSync(join(pkg, 'lib'), { recursive: true })
      // The plugin build admits the reviewed Host release, including through a pinned `engines.dsh` range.
      const dependencies = directory === 'ds-bot' ? { 'deep-view': manifest.dependencies?.['deep-view'] } : {}
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ ...manifest, main: 'lib/index.js', dependencies, peerDependencies: { '@deepseek-ai/dsh': version },
        ...manifest.engines?.dsh === undefined ? {} : { engines: { ...manifest.engines, dsh: version } } }))
      writeFileSync(join(pkg, 'lib/index.js'), '')
      if (directory === 'ds-bot' || directory === 'deep-view') writeFileSync(join(pkg, 'client.js'), 'export {}')
      writeFileSync(join(pkg, 'SOURCE.json'), JSON.stringify({ hostVersion: version }))
      const patch = manifest.dsh?.bundle?.patch
      if (patch) {
        mkdirSync(join(pkg, patch, '..'), { recursive: true })
        // Packaging gives the bridge Muse's own patch, which inserts the `feishu-channel` row the Host overlay disables.
        cpSync(directory === 'dsh-bridge' ? join(sourceRoot, 'compatibility/bridge.cordis.patch.yml') : join(source, patch), join(pkg, patch))
      }
      c({ sync: true, gzip: true, cwd: fixture, file: join(artifacts, `${manifest.name.replace('@', '').replace('/', '-')}-${pin.version}.tgz`) }, ['package'])
    }
    const host = join(home, 'host')
    mkdirSync(join(host, 'lib'), { recursive: true })
    writeFileSync(join(host, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(host, 'lib/index.js'), '')
    const defaults = loadOverlayPatches('muse-med', join(repositoryRoot, 'apps/desktop-host/config/defaults.cordis.patch.yml'))
    writeFileSync(join(host, 'cordis.patch.yml'), JSON.stringify(defaults.filter(patch => patch.id === 'permission'
      || patch.insert?.some(row => row.id === 'drama-settings' || row.id === 'ui-session-video'))))
    const project = prepareDevelopmentProject({
      composition, repositoryRoot, communityArtifactsDir: artifacts, projectDir: join(home, 'project'),
      cliDir: join(repositoryRoot, 'apps/cli'), hostDir: host,
      dependencyDir: join(repositoryRoot, 'node_modules/.pnpm/node_modules'),
      release: { schemaVersion: 1, version, hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION, nodeVersion: process.versions.node, pnpmVersion: '11.7.0' },
      // The composed rows are this case's subject; nothing here compares the
      // descriptor's platform or architecture.
      target: 'mac-x64',
    })
    const installAnchor = join(project, 'package.json')
    if (cloud) {
      // A copied owner layer must still precede the cloud product overlay.
      writeFileSync(join(project, 'cordis.patch.yml'), JSON.stringify([
        { id: 'dsh-visualize', disabled: false }, { id: 'dsh-visualize-bridge', disabled: false },
      ]))
    }
    const source = loadProfileDirectory('muse-med', cloud ? project : profileDir, installAnchor)
    const { profile, patches } = cloud ? { profile: source, patches: [] } : archiveDesktopUi(source, [], {})
    const overlay = fileURLToPath(new URL('../../desktop-host/config/desktop.cordis.patch.yml', import.meta.url))
    expect(profile.skippedBundles).toEqual([])
    expect(profile.layers.map(layer => layer.packageName)).toEqual([...DESKTOP_PROFILE_BUNDLES.slice(0, -2), ...botBundles])
    const modules = join(project, 'node_modules')
    // Cloud carry-live replaces real directories. Both profiles resolve Deep View from the reviewed batch.
    for (const name of botBundles) expect(lstatSync(join(modules, name)).isDirectory(), name).toBe(true)
    for (const name of ['ds-bot', 'deep-view']) expect(lstatSync(join(modules, name, 'client.js')).isFile()).toBe(true)
    expect(realpathSync(join(modules, 'ds-bot/node_modules/deep-view'))).toBe(realpathSync(join(modules, 'deep-view')))
    if (cloud) {
      expect(existsSync(join(modules, '@deepseek-ai/dsh-client-ui-session-video/package.json'))).toBe(true)
    } else {
      for (const name of ['@nagi-ovo/dsh-visualize', '@deepseek-ai/dsh-client-ui-session-video', '@deepseek-ai/dsh-client-ui-muse-market']) {
        expect(existsSync(join(modules, name)), name).toBe(false)
      }
    }
    const warnings: string[] = []
    const rows = composeEntries([
      ...profile.layers.map(layer => layer.patches),
      profile.patches,
      cloud ? loadOverlayPatches('muse-med', overlay) : desktopProductPatches(),
      patches,
    ], message => warnings.push(message))

    expect(rows.filter(row => row.id === 'bot')).toEqual([expect.objectContaining({ name: 'ds-bot' })])
    expect(rows.find(row => row.id === 'bot')?.disabled).not.toBe(true)
    expect(rows.find(row => row.id === 'deep-view')).toMatchObject({ name: 'deep-view' })
    if (cloud) {
      expect(rows.find(row => row.id === 'dsh-visualize')).toMatchObject({ name: '@nagi-ovo/dsh-visualize', disabled: true })
      expect(rows.find(row => row.id === 'dsh-visualize-bridge')).toMatchObject({ name: '@nagi-ovo/dsh-visualize/bridge', disabled: true })
      expect(rows.find(row => row.id === 'ui-session-video')).toMatchObject({ disabled: true, config: { pixelsPerSecond: 48 } })
    } else {
      for (const id of ['dsh-visualize', 'dsh-visualize-bridge', 'ui-session-video', 'ui-muse-market']) {
        expect(rows.find(row => row.id === id), id).toBeUndefined()
      }
    }
    expect(rows.find(row => row.id === 'ui-settings-general')).toMatchObject({ disabled: !cloud })
    expect(rows.find(row => row.id === 'session-video')).toMatchObject({ name: '@deepseek-ai/dsh-session-video' })
    for (const id of ['agent-notes', 'ui-settings-agent-notes']) {
      expect(rows.find(row => row.id === id), id).toMatchObject({ disabled: true })
    }
    for (const id of ['ui-agent-preset', 'ui-plugin-manager', 'ui-settings-plugins', 'ui-settings-plugin-inventory']) {
      expect(rows.find(row => row.id === id), id).toMatchObject({ disabled: true })
    }
    expect(rows.find(row => row.id === 'ui-permission')).toMatchObject({ disabled: false })
    expect(rows.find(row => row.id === 'goal-round-driver')?.config).toMatchObject({
      transientErrorResume: { maxAttempts: 3, delayMs: 120_000, codes: ['SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED'] },
    })
    expect(rows.find(row => row.id === 'permission')?.config).toMatchObject({ defaultPreset: 'danger-full-access', registerCommand: true })
    expect(rows.find(row => row.id === 'sandbox-policy')?.config).toMatchObject({ mode: 'danger-full-access' })
    expect(rows.find(row => row.id === 'approval')?.config).toEqual({ policy: 'never' })
    expect(rows.find(row => row.id === 'ui-settings-models')?.config).toEqual({ welcomeNotice: false })
    // Execution roots use the official Agent Teams service and board (`teamByDefault` in short-drama).
    expect(['agent-team', 'tool-agent-team', 'ui-agent-team'].map(id => rows.find(row => row.id === id))).toEqual([
      { id: 'agent-team', name: '@deepseek-ai/dsh-agent-team', config: { maxTasks: 256 } },
      { id: 'tool-agent-team', name: '@deepseek-ai/dsh-tool-agent-team' },
      { id: 'ui-agent-team', name: '@deepseek-ai/dsh-client-ui-agent-team' },
    ])
    for (const id of ['auto-review', 'experimental-inspector', 'session-inspector', 'speech-to-text', 'ui-voice-input']) {
      expect(rows.find(row => row.id === id), id).toBeUndefined()
    }
    expect(rows.find(row => row.id === 'llm-subscriptions')).toMatchObject({ name: 'dsh-plugin-subscriptions' })
    expect(profile.layers.map(layer => layer.packageName)).toContain('dsh-plugin-subscriptions')
    expect(readFileSync(join(project, 'package.json'), 'utf8')).toContain('dsh-plugin-subscriptions')
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-mcp-resources')).toEqual([
      { id: 'mcp-resources', name: '@deepseek-ai/dsh-mcp-resources' },
    ])
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-mcp-client')).toEqual([])
    expect(rows.find(row => row.id === 'webserver')).toMatchObject({ name: '@deepseek-ai/dsh-host-webserver' })
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-muse-account')).toEqual([
      { id: 'muse-account', name: '@deepseek-ai/dsh-muse-account', inject: ['tools', 'llm', 'sessions', 'sessionProjections', 'agentDefaultModel', 'museDesktopBridge', 'connection', 'webServer'], config: {
        remoteAccess: { __jsExpr: "process.env.MUSE_DESKTOP_DEVELOPMENT !== '1' || process.env.MUSE_DEV_REMOTE_ACCESS === '1'" },
        browserLoginViaWebsite: { __jsExpr: "process.env.DSH_MUSE_DEVELOPMENT_CLIENT === '1'" },
        webSearch: true, feedbackTools: true, consoleTools: true, mediaTools: true, douyinDownloadTool: true,
        dataStation: true, generationTools: false, videoGeneration: false, generationHistory: cloud ? 'account' : 'workspace',
        connectors: true, knowledgeTool: true,
        knowledgeSkills: { __jsExpr: "process.env.MUSE_COMPANY_KNOWLEDGE_SKILLS === '0' ? undefined : { desktopMcp: true, preferredMethods: ['muse-asset-design', 'muse-video-production', 'muse-episode-delivery', 'protagonist-asset-sheet'] }" },
        maskCredentialRefs: ['JUBIANAI_ADMIN_TOKEN', 'JUBIANAI_TOKEN'],
        textOnlyModels: [{ providerId: 'jubian', modelId: 'deepseek-v4.1-flash-abliterated' }],
        failureTrace: { calls: 20, summaryCalls: 5, maxFiles: 20, maxAgeDays: 14 },
        mediaNodePath: { __jsExpr: 'process.execPath' },
        mediaFfmpegPath: { __jsExpr: "process.env.DSH_FFMPEG_PATH || 'ffmpeg'" },
        mediaFfprobePath: { __jsExpr: "process.env.DSH_FFPROBE_PATH || 'ffprobe'" },
        excludedModelPrefixes: [], requestTimeoutMs: 60000,
        modelStreamIdleTimeoutMs: 120000,
        modelRetryPolicy: { mode: 'normal', maxRetries: 8, backoff: { initialDelayMs: 2000, maxDelayMs: 60000 },
          consecutiveRetryLimits: { PROMPT_USAGE_SHORTFALL: 1, INVALID_TOOL_ARGUMENTS: 2 },
          retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'PROMPT_USAGE_SHORTFALL'] },
        baseUrl: { __jsExpr: "process.env.DSH_MUSE_DEVELOPMENT_CLIENT === '1' ? process.env.MUSE_BASE_URL : process.env.MUSE_BASE_URL || 'https://muse.aigc-pipeline.cn'" },
        accountPinFile: { __jsExpr: 'process.env.MUSE_ACCOUNT_PIN_FILE' },
        remoteDeviceName: { __jsExpr: 'process.env.MUSE_DESKTOP_DEVICE_NAME' },
      } },
    ])
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-client-ui-muse-account')).toEqual([
      { id: 'ui-muse-account', name: '@deepseek-ai/dsh-client-ui-muse-account', config: {
        feedbackUrl: { __jsExpr: "new URL('/feedback', process.env.DSH_MUSE_DEVELOPMENT_CLIENT === '1' ? process.env.MUSE_BASE_URL : process.env.MUSE_BASE_URL || 'https://muse.aigc-pipeline.cn').href" },
        developmentLogin: { __jsExpr: "process.env.DSH_MUSE_DEVELOPMENT_CLIENT === '1'" },
      } },
    ])
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-drama-settings')).toEqual([
      { id: 'drama-settings', name: '@deepseek-ai/dsh-drama-settings' },
    ])
    expect(rows.filter(row => row.name === 'dsh-skill-mcp-panel')).toEqual([
      { id: 'skill-mcp-panel', name: 'dsh-skill-mcp-panel' },
    ])
    // The panel provides `mcpManager`; the base manager registers the same service name and must stay unmounted.
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-mcp-manager')).toEqual([
      { id: 'mcp-manager', name: '@deepseek-ai/dsh-mcp-manager', inject: ['credentials'], disabled: true },
    ])
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-tool-jubian')).toEqual([
      { id: 'tool-jubian', name: '@deepseek-ai/dsh-tool-jubian', config: {
        officialMcp: true, workspaceSecrets: false, videoRecoverySettings: true,
        promptRiskReview: {
          terms: ['国旗', '国徽', '党旗', '党徽', '军旗', '军徽', '政治标语', '领袖画像', '共产主义红色象征', '露骨色情', '血腥伤害', '极端主义标识'],
          contextChars: 24, maxMatches: 100,
        },
      } },
    ])
    expect(rows.filter(row => row.name === '@deepseek-ai/dsh-tool-audio-transcribe')).toEqual([])
    expect(rows.find(row => row.id === 'webserver')?.disabled).toBe(false)
    expect(warnings).toEqual([])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
