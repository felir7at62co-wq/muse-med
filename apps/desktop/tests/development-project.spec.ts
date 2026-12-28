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

describe('independent Bot profiles', () => {
  it('uses the same Bot composition for archive selection and both profile entry points', () => {
    const deploy = new URL('../../../deploy/', import.meta.url)
    const preparation = readFileSync(new URL('cloud-muse/server/prepare-server.sh', deploy), 'utf8')
    expect(preparation).toContain('pnpm --dir third_party/plugins/toolchain run build --target cloud-bot --out "$ARCHIVES"')
    for (const path of ['cloud-muse/server/prepare-profile.mts', 'person-muse/server/person-profile.mts']) {
      const source = readFileSync(new URL(path, deploy), 'utf8')
      expect(source, path).toMatch(/prepareDevelopmentProject\(\{[^}]*composition:\s*'cloud-bot'/u)
    }
  })

  it.each([
    ['cloud-bot', 'ds-bot-1.0.0.tgz'], ['cloud-bot', 'ds-bot/client.js'], ['cloud-bot', 'deep-view/client.js'],
    ['desktop', 'ds-bot-1.0.0.tgz'], ['desktop', 'ds-bot/client.js'], ['desktop', 'deep-view/client.js'],
    ['desktop', 'deep-view-1.0.0.tgz'], ['desktop', 'same pinned batch'],
  ] as const)('%s rejects a missing Bot resource (%s) before replacing an existing project', (composition, missing) => {
    const root = temporaryRoot()
    const { repositoryRoot, communityArtifactsDir } = communityFixture(root)
    const source = join(repositoryRoot, 'third_party/plugins')
    const cliDir = join(root, 'cli'), hostDir = join(root, 'host'), dependencyDir = join(root, 'hoisted')
    const projectDir = join(root, 'project')
    for (const path of [cliDir, join(hostDir, 'lib'), join(dependencyDir, 'ds-bot'), projectDir]) mkdirSync(path, { recursive: true })
    writeFileSync(join(cliDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.2.3' }))
    writeFileSync(join(hostDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version: '1.2.3' }))
    writeFileSync(join(hostDir, 'lib/index.js'), '')
    writeFileSync(join(dependencyDir, 'ds-bot/client.js'), 'stale hoist')
    writeFileSync(join(projectDir, 'marker'), 'existing')
    const sources = { 'deep-view': 'deep-view', 'dsh-visualize': '@nagi-ovo/dsh-visualize', 'ds-bot': 'ds-bot' }
    writeFileSync(join(source, 'sources.json'), JSON.stringify(Object.fromEntries(
      Object.keys(sources).map(directory => [directory, {
        version: '1.0.0', desktop: directory !== 'dsh-visualize' && !(directory === 'deep-view' && missing === 'same pinned batch'),
      }]),
    )))
    for (const [directory, name] of Object.entries(sources)) {
      const manifest = JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
      mkdirSync(join(source, directory))
      writeFileSync(join(source, directory, 'package.json'), manifest)
      if (missing === `${name}-1.0.0.tgz`) continue
      const cwd = join(root, directory)
      mkdirSync(join(cwd, 'package'), { recursive: true })
      writeFileSync(join(cwd, 'package/package.json'), manifest)
      writeFileSync(join(cwd, 'package/index.js'), '')
      if (missing !== `${name}/client.js`) writeFileSync(join(cwd, 'package/client.js'), 'export {}')
      writeFileSync(join(cwd, 'package/SOURCE.json'), JSON.stringify({ hostVersion: '1.2.3' }))
      c({ sync: true, gzip: true, cwd, file: join(communityArtifactsDir, `${name.replace('@', '').replace('/', '-')}-1.0.0.tgz`) }, ['package'])
    }
    expect(() => prepareDevelopmentProject({ repositoryRoot, communityArtifactsDir, projectDir, cliDir, hostDir, dependencyDir,
      composition, release: release(), target: 'mac-x64' })).toThrow(missing)
    expect(readFileSync(join(projectDir, 'marker'), 'utf8')).toBe('existing')
    expect(readFileSync(join(dependencyDir, 'ds-bot/client.js'), 'utf8')).toBe('stale hoist')
  })
})

describe('desktop development project', () => {
  it.each([
    ['^5.1.0', 'links a forward community dependency to the verified batch instead of the toolchain'],
    ['^6.0.0', 'rejects an incompatible batch dependency before replacing the existing project'],
  ])('%s: %s', (nativeVersionRange) => {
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
    const source = join(repositoryRoot, 'third_party/plugins')
    const toolchainIm = join(source, 'toolchain/node_modules/@xmanrui/dsh-im')
    mkdirSync(toolchainIm, { recursive: true })
    writeFileSync(join(toolchainIm, 'package.json'), JSON.stringify({ name: '@xmanrui/dsh-im', version: '6.2.0', main: 'index.js' }))
    writeFileSync(join(toolchainIm, 'index.js'), 'module.exports = 999\n')
    const definitions = [
      { source: 'dsh-bridge', name: '@wenbin_wb/dsh-bridge', version: '2.12.1',
        dependencies: { '@xmanrui/dsh-im': nativeVersionRange, 'plain-dependency': '1.0.0' },
        body: 'module.exports = require("@xmanrui/dsh-im") + require("plain-dependency")\n' },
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
    prepareDevelopmentProject(options)
    if (process.platform !== 'win32') expect(statSync(projectDir).mode & 0o777).toBe(0o700)
    const modules = join(projectDir, 'node_modules')
    expect(realpathSync(join(modules, '@wenbin_wb/dsh-bridge/node_modules/@xmanrui/dsh-im')))
      .toBe(realpathSync(join(modules, '@xmanrui/dsh-im')))
    expect(createRequire(join(projectDir, 'package.json'))('@wenbin_wb/dsh-bridge')).toBe(43)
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
    const excludedHoists = ['ds-bot', 'deep-view', 'muse-bot', '@nagi-ovo/dsh-visualize', '@deepseek-ai/dsh-client-ui-session-video']
    for (const name of excludedHoists) mkdirSync(join(hoisted, name), { recursive: true })
    writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.2.3', dependencies: { unhoisted: 'workspace:^' } }))
    writeFileSync(join(host, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version: '1.2.3' }))
    writeFileSync(join(host, 'lib/index.js'), '')
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: 'unhoisted', version: '1.2.3' }))
    symlinkSync(dependency, join(cli, 'node_modules/unhoisted'), process.platform === 'win32' ? 'junction' : 'dir')
    const project = prepareDevelopmentProject({ ...communityFixture(root),
      projectDir: join(root, 'runtime'), cliDir: cli, hostDir: host, dependencyDir: hoisted, release: release(), target: 'mac-arm64' })
    expect(realpathSync(join(project, 'node_modules/unhoisted'))).toBe(realpathSync(dependency))
    for (const name of excludedHoists) expect(existsSync(join(project, 'node_modules', name))).toBe(false)
    const descriptor = JSON.parse(readFileSync(join(project, 'desktop-runtime.json'), 'utf8')) as { platform: string; arch: string; sharedPackages: unknown[] }
    expect(descriptor).toMatchObject({ platform: 'darwin', arch: 'arm64' })
    expect(descriptor.sharedPackages).toContainEqual({ name: 'unhoisted', version: '1.2.3', path: 'node_modules/unhoisted' })
  })

  it.each([
    { required: false, residue: false }, { required: false, residue: true },
    { required: true, residue: false }, { required: true, residue: true },
  ])('ignores retired hoists while checking declared workspaces ($required, residue=$residue)', ({ required, residue }) => {
    const root = temporaryRoot()
    const cliDir = join(root, 'cli'), hostDir = join(root, 'host'), dependencyDir = join(root, 'hoisted')
    const projectDir = join(root, 'project'), removed = join(root, 'removed'), available = join(root, 'available')
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    const name = '@deepseek-ai/dsh-market-web'
    for (const directory of [cliDir, join(hostDir, 'lib'), join(hostDir, 'node_modules/@deepseek-ai'),
      join(dependencyDir, '@deepseek-ai'), removed, available]) mkdirSync(directory, { recursive: true })
    writeFileSync(join(cliDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.2.3' }))
    writeFileSync(join(hostDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version: '1.2.3',
      dependencies: required ? { [name]: 'workspace:*' } : {} }))
    writeFileSync(join(hostDir, 'lib/index.js'), '')
    writeFileSync(join(available, 'package.json'), JSON.stringify({ name: 'custom', version: '1.2.3' }))
    symlinkSync(available, join(dependencyDir, 'custom'), type)
    symlinkSync(removed, join(dependencyDir, name), type)
    symlinkSync(removed, join(dependencyDir, 'old'), type)
    symlinkSync(removed, join(hostDir, 'node_modules', name), type)
    rmSync(removed, { recursive: true })
    if (residue) mkdirSync(join(removed, 'node_modules'), { recursive: true })
    const options = { ...communityFixture(root), cliDir, hostDir, dependencyDir, projectDir,
      release: release(), target: 'mac-arm64' } as const
    if (required) {
      expect(() => prepareDevelopmentProject(options)).toThrow(`${name} is missing from`)
      return
    }
    prepareDevelopmentProject(options)
    const descriptor = JSON.parse(readFileSync(join(projectDir, 'desktop-runtime.json'), 'utf8')) as { sharedPackages: { name: string }[] }
    const names = descriptor.sharedPackages.map(pkg => pkg.name)
    expect(names).not.toContain(name)
    expect(names).not.toContain('old')
    expect(existsSync(join(projectDir, 'node_modules', name))).toBe(false)
    expect(existsSync(join(projectDir, 'node_modules/old'))).toBe(false)
    expect(existsSync(join(removed, 'node_modules'))).toBe(residue)
    expect(names).toContain('custom')
    expect(realpathSync(join(projectDir, 'node_modules/custom'))).toBe(realpathSync(available))
  })

  it('links a community dependency that only the checkout root installs, as pnpm does not hoist a direct dependency', () => {
    const root = temporaryRoot()
    const { repositoryRoot, communityArtifactsDir } = communityFixture(root)
    const cliDir = join(root, 'cli')
    const hostDir = join(root, 'host')
    const dependencyDir = join(root, 'hoisted')
    mkdirSync(cliDir)
    mkdirSync(join(hostDir, 'lib'), { recursive: true })
    mkdirSync(dependencyDir)
    writeFileSync(join(cliDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.2.3' }))
    writeFileSync(join(hostDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version: '1.2.3' }))
    writeFileSync(join(hostDir, 'lib/index.js'), '')
    const native = join(repositoryRoot, 'node_modules', 'native-binding')
    mkdirSync(native, { recursive: true })
    writeFileSync(join(native, 'package.json'), JSON.stringify({ name: 'native-binding', version: '3.1.1', main: 'index.js' }))
    writeFileSync(join(native, 'index.js'), 'module.exports = 7\n')
    const source = join(repositoryRoot, 'third_party/plugins')
    const manifest = { name: 'muse-native-user', version: '1.0.0', main: 'lib/index.js', dependencies: { 'native-binding': '3.1.1' } }
    writeFileSync(join(source, 'owned-downloads.json'), JSON.stringify({ 'muse-native-user': { version: '1.0.0' } }))
    mkdirSync(join(source, 'muse-native-user'))
    writeFileSync(join(source, 'muse-native-user/package.json'), JSON.stringify(manifest))
    const build = join(root, 'build')
    const directory = join(build, 'package')
    mkdirSync(join(directory, 'lib'), { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest))
    writeFileSync(join(directory, 'SOURCE.json'), JSON.stringify({ hostVersion: '1.2.3' }))
    writeFileSync(join(directory, 'lib/index.js'), 'module.exports = require("native-binding") + 1\n')
    c({ sync: true, gzip: true, cwd: build, file: join(communityArtifactsDir, 'muse-native-user-1.0.0.tgz') }, ['package'])
    const projectDir = prepareDevelopmentProject({ repositoryRoot, communityArtifactsDir, cliDir, hostDir, dependencyDir,
      projectDir: join(root, 'development'), release: release(), target: 'mac-arm64' })
    expect(createRequire(join(projectDir, 'package.json'))('muse-native-user')).toBe(8)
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
