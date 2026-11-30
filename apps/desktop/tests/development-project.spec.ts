import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { c } from 'tar'
import { afterEach, describe, expect, it } from 'vitest'
import { copyDevelopmentUserPatch, prepareDevelopmentProject } from '../scripts/development-project.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { DesktopProjectManager } from '../src/project-manager.ts'
import { resolveDesktopPaths } from '../src/paths.ts'
import type { DesktopRelease } from '../src/release.ts'

const roots: string[] = []

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-development-test-'))
  roots.push(root)
  return root
}

/** The checkout and artifact directories a development project reads its community pins from. */
function communityFixture(root: string): { repositoryRoot: string; communityArtifactsDir: string } {
  const repositoryRoot = join(root, 'repository')
  mkdirSync(join(repositoryRoot, 'third_party', 'plugins'), { recursive: true })
  writeFileSync(join(repositoryRoot, 'third_party', 'plugins', 'sources.json'), '{}\n')
  writeFileSync(join(repositoryRoot, 'third_party', 'plugins', 'owned-downloads.json'), '{}\n')
  const communityArtifactsDir = join(root, 'community')
  mkdirSync(communityArtifactsDir, { recursive: true })
  return { repositoryRoot, communityArtifactsDir }
}

function release(version = '1.2.3'): DesktopRelease {
  return {
    schemaVersion: 1,
    version,
    hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
    nodeVersion: '24.17.0',
    pnpmVersion: '11.7.0',
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop development project', () => {
  it.each([false, true])('loads the reviewed Bot in development, legacy alias tarball present=%s', (archivePresent) => {
    const root = temporaryRoot()
    const { repositoryRoot, communityArtifactsDir } = communityFixture(root)
    const cliDir = join(root, 'cli'), hostDir = join(root, 'host'), dependencyDir = join(root, 'dependencies')
    mkdirSync(cliDir)
    mkdirSync(join(hostDir, 'lib'), { recursive: true })
    mkdirSync(dependencyDir)
    writeFileSync(join(cliDir, 'package.json'), '{"name":"@deepseek-ai/dsh","version":"1.2.3"}\n')
    writeFileSync(join(hostDir, 'package.json'), '{"name":"@deepseek-ai/dsh-desktop-host","version":"1.2.3"}\n')
    writeFileSync(join(hostDir, 'lib/index.js'), '')
    const sources = join(repositoryRoot, 'third_party/plugins')
    writeFileSync(join(sources, 'sources.json'), JSON.stringify({ 'ds-bot': { version: '0.3.8' }, 'muse-bot': { version: '0.2.4' } }))
    mkdirSync(join(sources, 'ds-bot'))
    const manifest = '{"name":"ds-bot","version":"0.3.8","main":"plugin.cjs"}\n'
    writeFileSync(join(sources, 'ds-bot', 'package.json'), manifest)
    const reviewed = join(root, 'reviewed/package')
    mkdirSync(reviewed, { recursive: true })
    writeFileSync(join(reviewed, 'package.json'), manifest)
    writeFileSync(join(reviewed, 'plugin.cjs'), 'module.exports = "Bot surface"\n')
    writeFileSync(join(reviewed, 'SOURCE.json'), '{"hostVersion":"1.2.3"}')
    c({ sync: true, gzip: true, cwd: join(root, 'reviewed'),
      file: join(communityArtifactsDir, 'ds-bot-0.3.8.tgz') }, ['package'])
    if (archivePresent) {
      const archived = join(root, 'archived/package')
      mkdirSync(archived, { recursive: true })
      writeFileSync(join(archived, 'package.json'), '{"name":"muse-bot","version":"0.2.4"}')
      c({ sync: true, gzip: true, cwd: join(root, 'archived'),
        file: join(communityArtifactsDir, 'muse-bot-0.2.4.tgz') }, ['package'])
    }
    const project = prepareDevelopmentProject({ repositoryRoot, communityArtifactsDir,
      projectDir: join(root, 'project'), cliDir, hostDir, dependencyDir, release: release(), target: 'mac-arm64' })
    const projectManifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    expect(projectManifest.dsh.profile.bundles.filter(bundle => bundle === 'ds-bot')).toHaveLength(1)
    expect(projectManifest.dsh.profile.bundles).not.toContain('muse-bot')
    expect(projectManifest.dependencies).not.toHaveProperty('muse-bot')
    expect(createRequire(join(project, 'package.json'))('ds-bot')).toBe('Bot surface')
    expect(existsSync(join(project, 'node_modules/muse-bot'))).toBe(false)
  })

  it.each([
    ['^5.1.0', '3.1.1', 'links pinned dependencies from the verified batch and workspace root'],
    ['^6.0.0', '3.1.1', 'rejects an incompatible batch dependency before replacing the existing project'],
    ['^5.1.0', '2.0.0', 'rejects an incompatible workspace-root dependency before replacing the existing project'],
  ])('%s and %s: %s', (nativeVersionRange, rootVersion) => {
    const root = temporaryRoot()
    const { repositoryRoot, communityArtifactsDir } = communityFixture(root)
    const cliDir = join(root, 'cli')
    const hostDir = join(root, 'host')
    const dependencyDir = join(root, 'hoisted')
    const projectDir = join(root, 'development')
    mkdirSync(cliDir)
    mkdirSync(join(hostDir, 'lib'), { recursive: true })
    mkdirSync(join(dependencyDir, 'plain-dependency'), { recursive: true })
    mkdirSync(projectDir)
    writeFileSync(join(cliDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.2.3' }))
    writeFileSync(join(hostDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version: '1.2.3' }))
    writeFileSync(join(hostDir, 'lib/index.js'), '')
    writeFileSync(join(dependencyDir, 'plain-dependency/package.json'), JSON.stringify({ name: 'plain-dependency', version: '1.0.0', main: 'index.js' }))
    writeFileSync(join(dependencyDir, 'plain-dependency/index.js'), 'module.exports = 1\n')
    const rootDependency = join(repositoryRoot, 'node_modules', 'root-dependency')
    mkdirSync(rootDependency, { recursive: true })
    writeFileSync(join(rootDependency, 'package.json'), JSON.stringify({ name: 'root-dependency', version: rootVersion, main: 'index.js' }))
    writeFileSync(join(rootDependency, 'index.js'), 'module.exports = 2\n')
    const source = join(repositoryRoot, 'third_party/plugins')
    const toolchainIm = join(source, 'toolchain/node_modules/@xmanrui/dsh-im')
    mkdirSync(toolchainIm, { recursive: true })
    writeFileSync(join(toolchainIm, 'package.json'), JSON.stringify({ name: '@xmanrui/dsh-im', version: '6.2.0', main: 'index.js' }))
    writeFileSync(join(toolchainIm, 'index.js'), 'module.exports = 999\n')
    const definitions = [
      { source: 'dsh-bridge', name: '@wenbin_wb/dsh-bridge', version: '2.12.1',
        dependencies: { '@xmanrui/dsh-im': nativeVersionRange, 'plain-dependency': '1.0.0', 'root-dependency': '3.1.1' },
        body: 'module.exports = require("@xmanrui/dsh-im") + require("plain-dependency") + require("root-dependency")\n' },
      { source: 'dsh-im', name: '@xmanrui/dsh-im', version: '5.1.0', dependencies: {}, body: 'module.exports = 42\n' },
    ]
    writeFileSync(join(source, 'sources.json'), JSON.stringify(Object.fromEntries(
      definitions.map(pkg => [pkg.source, { version: pkg.version }]),
    )))
    for (const pkg of definitions) {
      const build = join(root, `build-${pkg.source}`)
      const directory = join(build, 'package')
      mkdirSync(join(directory, 'lib'), { recursive: true })
      mkdirSync(join(source, pkg.source))
      const manifest = { name: pkg.name, version: pkg.version, main: 'lib/index.js', dependencies: pkg.dependencies }
      writeFileSync(join(source, pkg.source, 'package.json'), JSON.stringify(manifest))
      writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest))
      writeFileSync(join(directory, 'SOURCE.json'), JSON.stringify({ hostVersion: '1.2.3' }))
      writeFileSync(join(directory, 'lib/index.js'), pkg.body)
      c({ sync: true, gzip: true, cwd: build,
        file: join(communityArtifactsDir, `${pkg.name.replace('@', '').replace('/', '-')}-${pkg.version}.tgz`) }, ['package'])
    }
    const previous = join(projectDir, 'existing-state')
    writeFileSync(previous, 'previous project must survive failed preparation\n')
    const options = { repositoryRoot, communityArtifactsDir, cliDir, hostDir, dependencyDir, projectDir,
      release: release(), target: 'mac-arm64' } as const
    if (nativeVersionRange === '^6.0.0') {
      expect(() => prepareDevelopmentProject(options)).toThrow(
        /incompatible pinned community dependency @xmanrui\/dsh-im@\^6\.0\.0; batch contains 5\.1\.0/u,
      )
      expect(readFileSync(previous, 'utf8')).toBe('previous project must survive failed preparation\n')
      return
    }
    if (rootVersion !== '3.1.1') {
      expect(() => prepareDevelopmentProject(options)).toThrow('missing pinned community dependency root-dependency@3.1.1')
      expect(readFileSync(previous, 'utf8')).toBe('previous project must survive failed preparation\n')
      return
    }
    prepareDevelopmentProject(options)
    if (process.platform !== 'win32') expect(statSync(projectDir).mode & 0o777).toBe(0o700)
    const modules = join(projectDir, 'node_modules')
    expect(realpathSync(join(modules, '@wenbin_wb/dsh-bridge/node_modules/@xmanrui/dsh-im')))
      .toBe(realpathSync(join(modules, '@xmanrui/dsh-im')))
    expect(realpathSync(join(modules, '@wenbin_wb/dsh-bridge/node_modules/root-dependency'))).toBe(realpathSync(rootDependency))
    expect(createRequire(join(projectDir, 'package.json'))('@wenbin_wb/dsh-bridge')).toBe(45)
    expect(readFileSync(join(toolchainIm, 'index.js'), 'utf8')).toBe('module.exports = 999\n')
  })

  it('includes declared workspace packages missing from the hoist directory in the runtime inventory', () => {
    const root = temporaryRoot()
    const cli = join(root, 'cli')
    const host = join(root, 'host')
    const dependency = join(root, 'unhoisted')
    const hoisted = join(root, 'hoisted')
    mkdirSync(join(cli, 'node_modules'), { recursive: true })
    mkdirSync(join(host, 'lib'), { recursive: true })
    mkdirSync(dependency)
    mkdirSync(hoisted)
    writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.2.3', dependencies: { unhoisted: 'workspace:^' } }))
    writeFileSync(join(host, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version: '1.2.3' }))
    writeFileSync(join(host, 'lib/index.js'), '')
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: 'unhoisted', version: '1.2.3' }))
    symlinkSync(dependency, join(cli, 'node_modules/unhoisted'), process.platform === 'win32' ? 'junction' : 'dir')
    const project = prepareDevelopmentProject({ ...communityFixture(root),
      projectDir: join(root, 'runtime'), cliDir: cli, hostDir: host, dependencyDir: hoisted, release: release(), target: 'mac-arm64' })
    expect(realpathSync(join(project, 'node_modules/unhoisted'))).toBe(realpathSync(dependency))
    const descriptor = JSON.parse(readFileSync(join(project, 'desktop-runtime.json'), 'utf8')) as { platform: string; arch: string; sharedPackages: unknown[] }
    expect(descriptor).toMatchObject({ platform: 'darwin', arch: 'arm64' })
    expect(descriptor.sharedPackages).toContainEqual({ name: 'unhoisted', version: '1.2.3', path: 'node_modules/unhoisted' })
  })

  it.each([
    ['dsh-ffmpeg', 'sources.json'],
    ['muse-hongguo-download', 'owned-downloads.json'],
    ['muse-douyin-download', 'owned-downloads.json'],
    ['muse-reverse-tools', 'owned-downloads.json'],
    ['muse-fanqie-download', 'owned-downloads.json'],
    ['muse-qimao-data', 'owned-downloads.json'],
    ['muse-source-research', 'owned-downloads.json'],
    ['muse-skill-evolution', 'owned-downloads.json'],
    ['muse-lvpaopao', 'owned-downloads.json'],
  ])('manages %s without modifying the linked workspace packages', async (pluginName, pinFile) => {
    const root = temporaryRoot()
    const cli = join(root, 'apps', 'cli')
    const host = join(root, 'apps', 'desktop-host')
    const dependencies = join(root, 'workspace-dependencies')
    mkdirSync(join(cli, 'lib'), { recursive: true })
    mkdirSync(join(host, 'lib'), { recursive: true })
    mkdirSync(join(dependencies, '@scope'), { recursive: true })
    mkdirSync(join(dependencies, '@deepseek-ai', 'dsh'), { recursive: true })
    writeFileSync(join(cli, 'package.json'), '{"name":"@deepseek-ai/dsh","version":"1.2.3"}\n')
    writeFileSync(join(host, 'package.json'), '{"name":"@deepseek-ai/dsh-desktop-host","version":"1.2.3"}\n')
    writeFileSync(join(host, 'lib', 'index.js'), '')
    writeFileSync(join(dependencies, '@deepseek-ai', 'dsh', 'package.json'), '{}\n')
    mkdirSync(join(dependencies, 'plain-dependency'))
    writeFileSync(join(dependencies, 'plain-dependency', 'package.json'), '{"version":"1.0.0"}\n')
    mkdirSync(join(dependencies, '@scope', 'dependency'))
    writeFileSync(join(dependencies, '@scope', 'dependency', 'package.json'), '{}\n')

    const source = join(root, 'third_party', 'plugins')
    const artifacts = join(root, 'community')
    mkdirSync(join(source, pluginName), { recursive: true })
    mkdirSync(artifacts)
    const packageDir = join(root, 'package')
    mkdirSync(join(packageDir, 'lib'), { recursive: true })
    const pluginManifest = { name: pluginName, version: '2.1.5', main: 'lib/index.js', dependencies: { 'plain-dependency': '1.0.0' } }
    writeFileSync(join(source, 'sources.json'), '{}\n')
    writeFileSync(join(source, 'owned-downloads.json'), '{}\n')
    writeFileSync(join(source, pinFile), JSON.stringify({ [pluginName]: { version: '2.1.5' } }))
    writeFileSync(join(source, pluginName, 'package.json'), JSON.stringify(pluginManifest))
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify(pluginManifest))
    writeFileSync(join(packageDir, 'SOURCE.json'), JSON.stringify({ hostVersion: '1.2.3' }))
    writeFileSync(join(packageDir, 'lib/index.js'), 'module.exports = 42')
    const artifact = join(artifacts, `${pluginName}-2.1.5.tgz`)
    c({ sync: true, gzip: true, cwd: root, file: artifact }, ['package'])
    const project = prepareDevelopmentProject({
      repositoryRoot: root,
      communityArtifactsDir: artifacts,
      projectDir: join(root, 'development'),
      cliDir: cli,
      hostDir: host,
      dependencyDir: dependencies,
      release: release(),
      target: 'win-x64',
    })
    expect(realpathSync(join(project, 'node_modules', '@deepseek-ai', 'dsh'))).toBe(realpathSync(cli))
    expect(realpathSync(join(project, 'node_modules', '@deepseek-ai', 'dsh-desktop-host'))).toBe(realpathSync(host))
    expect(realpathSync(join(project, 'node_modules', 'plain-dependency')))
      .toBe(realpathSync(join(dependencies, 'plain-dependency')))
    expect(realpathSync(join(project, 'node_modules', '@scope', 'dependency')))
      .toBe(realpathSync(join(dependencies, '@scope', 'dependency')))
    const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(createRequire(join(project, 'package.json'))(pluginName)).toBe(42)
    expect(realpathSync(join(project, 'node_modules', pluginName, 'node_modules/plain-dependency'))).toBe(realpathSync(join(dependencies, 'plain-dependency')))
    rmSync(artifact)
    expect(() => prepareDevelopmentProject({
      projectDir: project, cliDir: cli, hostDir: host, dependencyDir: dependencies,
      release: release(), repositoryRoot: root, communityArtifactsDir: artifacts, target: 'win-x64',
    })).toThrow(/community.*missing|missing.*community/u)
    expect(createRequire(join(project, 'package.json')).resolve(pluginName)).toContain('index.js')
    expect(manifest.dependencies['@deepseek-ai/dsh']).toBe('1.2.3')
    expect(manifest.dependencies['@deepseek-ai/dsh-desktop-host']).toBe('1.2.3')
    expect(manifest.dependencies[pluginName]).toBe('2.1.5')
    writeFileSync(join(packageDir, 'SOURCE.json'), JSON.stringify({ hostVersion: '0.0.1' }))
    c({ sync: true, gzip: true, cwd: root, file: artifact }, ['package'])
    const options = {
      projectDir: project, cliDir: cli, hostDir: host, dependencyDir: dependencies,
      release: release(), repositoryRoot: root, communityArtifactsDir: artifacts, target: 'win-x64',
    } as const
    expect(() => prepareDevelopmentProject(options)).toThrow(/incompatible community artifact/u)
    symlinkSync(dependencies, join(packageDir, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    c({ sync: true, gzip: true, cwd: root, file: artifact }, ['package'])
    expect(() => prepareDevelopmentProject(options)).toThrow(/unsafe community archive/u)
    const descriptor = JSON.parse(readFileSync(join(project, 'desktop-runtime.json'), 'utf8')) as { platform: string; arch: string }
    expect(descriptor).toMatchObject({ platform: 'win32', arch: 'x64' })
    const manager = new DesktopProjectManager(resolveDesktopPaths(join(root, 'home')), {
      dsh: project,
    })
    await manager.applyRelease()
    await manager.disableAllPlugins()
    expect(readFileSync(join(cli, 'package.json'), 'utf8')).toBe('{"name":"@deepseek-ai/dsh","version":"1.2.3"}\n')
    expect(readFileSync(join(host, 'lib', 'index.js'), 'utf8')).toBe('')
  })

  it('rejects a CLI package from another release', () => {
    const root = temporaryRoot()
    const cli = join(root, 'apps', 'cli')
    const host = join(root, 'apps', 'desktop-host')
    const dependencies = join(root, 'workspace-dependencies')
    mkdirSync(join(cli, 'lib'), { recursive: true })
    mkdirSync(join(host, 'lib'), { recursive: true })
    mkdirSync(dependencies, { recursive: true })
    writeFileSync(join(cli, 'package.json'), '{"name":"@deepseek-ai/dsh","version":"2.0.0"}\n')
    writeFileSync(join(host, 'package.json'), '{"name":"@deepseek-ai/dsh-desktop-host","version":"1.2.3"}\n')
    writeFileSync(join(host, 'lib', 'index.js'), '')
    expect(() => prepareDevelopmentProject({
      repositoryRoot: root,
      communityArtifactsDir: join(root, 'community'),
      projectDir: join(root, 'development'),
      cliDir: cli,
      hostDir: host,
      dependencyDir: dependencies,
      release: release(),
      target: 'mac-x64',
    })).toThrow(/must be @deepseek-ai\/dsh@1\.2\.3/u)
  })
})

describe('desktop development user patch', () => {
  it('copies only the selected file with private permissions and preserves its source', () => {
    const root = temporaryRoot()
    const project = join(root, 'project')
    const source = join(root, 'selected.yml')
    const target = join(project, 'cordis.patch.yml')
    mkdirSync(project, { mode: 0o755 })
    const contents = Buffer.from('- id: selected\n  config:\n    value: "private fixture"\n')
    writeFileSync(source, contents, { mode: 0o640 })
    chmodSync(source, 0o640)
    chmodSync(project, 0o755)
    writeFileSync(target, 'previous patch\n', { mode: 0o644 })
    const before = statSync(source)
    copyDevelopmentUserPatch(project, source)
    expect(readFileSync(target)).toEqual(contents)
    expect(readFileSync(source)).toEqual(contents)
    expect(statSync(source).mtimeMs).toBe(before.mtimeMs)
    expect(statSync(source).ino).toBe(before.ino)
    if (process.platform !== 'win32') {
      expect(statSync(source).mode & 0o777).toBe(0o640)
      expect(statSync(project).mode & 0o777).toBe(0o700)
      expect(statSync(target).mode & 0o777).toBe(0o600)
    }
  })

  it('does not inspect paths when no user patch was selected', () => {
    const project = join(temporaryRoot(), 'absent')
    copyDevelopmentUserPatch(project, undefined)
    expect(existsSync(project)).toBe(false)
  })

  it.each(['missing', 'directory'])('refuses a %s source before creating a patch', (kind) => {
    const root = temporaryRoot()
    const project = join(root, 'project')
    const source = join(root, 'selected.yml')
    mkdirSync(project)
    if (kind === 'directory') mkdirSync(source)
    expect(() => { copyDevelopmentUserPatch(project, source) }).toThrow()
    expect(existsSync(join(project, 'cordis.patch.yml'))).toBe(false)
  })

  it.each(['directory', 'link'])('refuses a %s target without changing its referent', (kind) => {
    const root = temporaryRoot()
    const project = join(root, 'project')
    const source = join(root, 'selected.yml')
    const outside = join(root, 'outside')
    const target = join(project, 'cordis.patch.yml')
    mkdirSync(project)
    mkdirSync(outside)
    writeFileSync(source, 'selected\n')
    writeFileSync(join(outside, 'retained'), 'unchanged\n')
    if (kind === 'directory') mkdirSync(target)
    else symlinkSync(outside, target, process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => { copyDevelopmentUserPatch(project, source) }).toThrow(/target must be a regular file/u)
    expect(readFileSync(join(outside, 'retained'), 'utf8')).toBe('unchanged\n')
    expect(readFileSync(source, 'utf8')).toBe('selected\n')
  })

  it('refuses a linked source and a linked project directory', () => {
    const root = temporaryRoot()
    const project = join(root, 'project')
    const source = join(root, 'selected.yml')
    const linked = join(root, 'linked')
    mkdirSync(project)
    writeFileSync(source, 'selected\n')
    symlinkSync(project, linked, process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => { copyDevelopmentUserPatch(project, linked) }).toThrow(/source must be a regular file/u)
    expect(() => { copyDevelopmentUserPatch(linked, source) }).toThrow(/project must be a directory/u)
    expect(existsSync(join(project, 'cordis.patch.yml'))).toBe(false)
  })

  it('refuses to replace its source file in place', () => {
    const project = temporaryRoot()
    const source = join(project, 'cordis.patch.yml')
    writeFileSync(source, 'selected\n')
    expect(() => { copyDevelopmentUserPatch(project, source) }).toThrow(/source must differ/u)
    expect(readFileSync(source, 'utf8')).toBe('selected\n')
  })
})
