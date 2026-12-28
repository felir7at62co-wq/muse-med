/** Prepare a disposable npm project for an unpackaged Desktop or an independent Cloud Bot. */

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from 'node:fs'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { extract } from 'tar'
import { satisfies } from 'semver'
import { CLOUD_BOT_SOURCES, selectCommunitySources } from '../../../third_party/plugins/source-selection.mjs'
import { DESKTOP_ARCHIVED_UI_PACKAGES, DESKTOP_DEEP_VIEW_PACKAGE, DESKTOP_MUSE_BOT_PACKAGE } from '../src/core-package-set.ts'
import { createDevelopmentProjectMetadata } from '../src/project-manager.ts'
import type { DesktopRelease } from '../src/release.ts'
import { DESKTOP_RUNTIME_FILE, type DesktopRuntimeDescriptor } from '../src/runtime-tree.ts'
import type { DesktopAutoUpdateTarget } from './desktop-auto-update-environment.mjs'
import { desktopTargetPlatform } from './desktop-build-paths.mjs'

interface PackageManifest {
  readonly name?: string
  readonly version?: string
  readonly main?: string
  readonly dependencies?: Readonly<Record<string, string>>
}

/**
 * Copy an explicitly selected user patch into the prepared development profile without changing its source.
 * Existing regular targets are replaced atomically; links and other file types are refused.
 * The project and copied patch use owner-only permissions. Contents are copied without filtering or logging.
 * @param projectDir - Prepared development project directory, which must not be a link.
 * @param sourceFile - Existing regular file to copy, or undefined to leave the profile unchanged.
 */
export function copyDevelopmentUserPatch(projectDir: string, sourceFile: string | undefined): void {
  if (sourceFile === undefined) return
  const target = join(projectDir, 'cordis.patch.yml')
  if (!lstatSync(sourceFile).isFile()) throw new Error('desktop development: user patch source must be a regular file')
  if (!lstatSync(projectDir).isDirectory()) throw new Error('desktop development: project must be a directory, not a link')
  let targetExists = false
  try {
    if (!lstatSync(target).isFile()) throw new Error('desktop development: user patch target must be a regular file')
    targetExists = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (targetExists && realpathSync(sourceFile) === realpathSync(target)) {
    throw new Error('desktop development: user patch source must differ from its target')
  }
  chmodSync(projectDir, 0o700)
  const staging = mkdtempSync(join(projectDir, '.user-patch-'))
  try {
    const temporary = join(staging, 'cordis.patch.yml')
    writeFileSync(temporary, readFileSync(sourceFile), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, target)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** Inputs whose locations differ between the launcher and isolated tests. */
export interface DevelopmentProjectOptions {
  /** Independent cloud and personal profiles also load the visualization bundle. Desktop is the default. */
  readonly composition?: 'desktop' | 'cloud-bot'
  /** Checkout owning the pinned community source and frozen toolchain. */
  readonly repositoryRoot: string
  /** Tarballs emitted by the existing source builder for development. */
  readonly communityArtifactsDir: string
  /** Directory replaced with the generated development project. */
  readonly projectDir: string
  /** Current workspace's `apps/cli` package directory. */
  readonly cliDir: string
  /** Current workspace's private Desktop Host application directory. */
  readonly hostDir: string
  /** pnpm's workspace-wide virtual-hoist directory. */
  readonly dependencyDir: string
  /** Release identity written into the disposable project metadata. */
  readonly release: DesktopRelease
  /** Build target whose prepared payload the disposable project runs against. */
  readonly target: DesktopAutoUpdateTarget
}

function readManifest(path: string): PackageManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
}

function removeOwnedPath(path: string): void {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (stat.isSymbolicLink()) {
    unlinkSync(path)
    return
  }
  if (stat.isDirectory()) {
    rmSync(path, { recursive: true })
    return
  }
  unlinkSync(path)
}

function linkDirectory(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true })
  symlinkSync(realpathSync(source), destination, process.platform === 'win32' ? 'junction' : 'dir')
}

/** Hoists can outlive removed workspaces. Declared workspace and plugin dependencies are checked separately. */
function availableHoist(entry: Dirent): boolean {
  if (!entry.isSymbolicLink()) return entry.isDirectory()
  const target = join(entry.parentPath, entry.name)
  if (entry.name.startsWith('@')) return statSync(target, { throwIfNoEntry: false })?.isDirectory() === true
  // Removing a workspace can leave only an ignored node_modules directory at the link target.
  return statSync(join(target, 'package.json'), { throwIfNoEntry: false })?.isFile() === true
}

function mirrorDependencyLinks(sourceRoot: string, destinationRoot: string, excluded: readonly string[]): string[] {
  const names: string[] = []
  for (const entry of readdirSync(sourceRoot, { withFileTypes: true })) {
    if (entry.name === '.bin' || !availableHoist(entry)) continue
    const source = join(sourceRoot, entry.name)
    if (entry.name.startsWith('@')) {
      mkdirSync(join(destinationRoot, entry.name), { recursive: true })
      for (const scoped of readdirSync(source, { withFileTypes: true })) {
        const name = `${entry.name}/${scoped.name}`
        if (!availableHoist(scoped) || excluded.includes(name)) continue
        linkDirectory(join(source, scoped.name), join(destinationRoot, entry.name, scoped.name))
        names.push(name)
      }
      continue
    }
    if (excluded.includes(entry.name)) continue
    linkDirectory(source, join(destinationRoot, entry.name))
    names.push(entry.name)
  }
  return names
}

/** Configured workspace plugins must resolve from the profile even when pnpm does not hoist them. */
function mirrorWorkspaceDependencies(roots: readonly string[], destinationRoot: string): string[] {
  const names: string[] = []
  const visited = new Set<string>()
  const visit = (directory: string): void => {
    const source = realpathSync(directory)
    if (visited.has(source)) return
    visited.add(source)
    const manifest = readManifest(join(source, 'package.json'))
    for (const [name, specifier] of Object.entries(manifest.dependencies ?? {})) {
      if (!specifier.startsWith('workspace:')) continue
      const dependency = join(source, 'node_modules', ...name.split('/'))
      if (!existsSync(join(dependency, 'package.json'))) {
        throw new Error(`desktop development: ${name} is missing from ${source}; run pnpm install`)
      }
      const destination = join(destinationRoot, ...name.split('/'))
      removeOwnedPath(destination)
      linkDirectory(dependency, destination)
      names.push(name)
      visit(dependency)
    }
  }
  for (const directory of roots) visit(directory)
  return names
}

/**
 * Replace one disposable project after validating its archives and dependency versions.
 * Community dependencies resolve to the same batch's verified package before toolchain links.
 * @param options - Project destination, CLI package, release identity, and build target.
 * @returns the absolute project directory supplied by the caller.
 */
export function prepareDevelopmentProject(options: DevelopmentProjectOptions): string {
  const cliManifest = readManifest(join(options.cliDir, 'package.json'))
  if (cliManifest.name !== '@deepseek-ai/dsh' || cliManifest.version !== options.release.version) {
    throw new Error(
      `desktop development: apps/cli must be @deepseek-ai/dsh@${options.release.version}, found `
      + `${String(cliManifest.name)}@${String(cliManifest.version)}`,
    )
  }
  if (!existsSync(options.dependencyDir)) {
    throw new Error('desktop development: workspace dependency links are missing; run pnpm install')
  }
  const hostManifest = readManifest(join(options.hostDir, 'package.json'))
  if (hostManifest.name !== '@deepseek-ai/dsh-desktop-host' || hostManifest.version !== options.release.version) {
    throw new Error(
      `desktop development: apps/desktop-host must be @deepseek-ai/dsh-desktop-host@${options.release.version}, found `
      + `${String(hostManifest.name)}@${String(hostManifest.version)}`,
    )
  }
  if (!existsSync(join(options.hostDir, 'lib', 'index.js'))) {
    throw new Error('desktop development: apps/desktop-host/lib/index.js is missing; run pnpm run build')
  }

  const sourceRoot = join(options.repositoryRoot, 'third_party', 'plugins')
  const pins = {
    ...JSON.parse(readFileSync(join(sourceRoot, 'sources.json'), 'utf8')) as Record<string, { version: string; desktop?: boolean }>,
    ...JSON.parse(readFileSync(join(sourceRoot, 'owned-downloads.json'), 'utf8')) as Record<string, { version: string; desktop?: boolean }>,
  }
  const composition = options.composition ?? 'desktop'
  const sources = selectCommunitySources(pins, undefined, composition)
  const additionalBundles: string[] = []
  mkdirSync(dirname(options.projectDir), { recursive: true })
  const staging = mkdtempSync(join(dirname(options.projectDir), '.community-'))
  const destinationModules = join(options.projectDir, 'node_modules')
  const packages: Array<{
    directory: string
    name: string
    version: string
    dependencySpecs: Array<[string, string]>
    dependencies: Array<[string, string]>
  }> = []
  try {
    for (const source of sources) {
      const pin = pins[source]
      if (!pin || !/^[a-z0-9-]+$/u.test(source)) throw new Error('desktop development: invalid community source name')
      const expected = readManifest(join(sourceRoot, source, 'package.json'))
      const name = expected.name
      if (name === undefined || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(name) || expected.version !== pin.version) {
        throw new Error('desktop development: invalid pinned community manifest')
      }
      const archive = join(options.communityArtifactsDir, `${name.replace('@', '').replace('/', '-')}-${pin.version}.tgz`)
      if (!existsSync(archive)) {
        const recovery = composition === 'cloud-bot' ? 'rebuild the cloud-bot plugin archives' : 'run pnpm run dev:desktop without --skip-build'
        throw new Error(`desktop development: community artifact missing: ${archive}; ${recovery}`)
      }
      const directory = join(staging, source)
      mkdirSync(directory)
      extract({ file: archive, cwd: directory, sync: true, strip: 1, strict: true, filter(path, entry) {
        const parts = path.replaceAll('\\', '/').split('/')
        if (parts[0] !== 'package' || parts.some(part => part === '..' || part.includes(':')) || !('type' in entry) || !['File', 'Directory'].includes(entry.type)) {
          throw new Error(`desktop development: unsafe community archive entry ${path}`)
        }
        return true
      } })
      const manifest = readManifest(join(directory, 'package.json'))
      const sourceMetadata = JSON.parse(readFileSync(join(directory, 'SOURCE.json'), 'utf8')) as { hostVersion?: string }
      const main = relative(directory, resolve(directory, manifest.main ?? ''))
      if (manifest.name !== name || manifest.version !== pin.version || sourceMetadata.hostVersion !== options.release.version
        || !main || main.startsWith('..') || isAbsolute(main) || !existsSync(join(directory, main))) {
        throw new Error(`desktop development: incompatible community artifact ${name}; rebuild with pnpm run dev:desktop`)
      }
      const dependencySpecs = Object.entries(manifest.dependencies ?? {})
      for (const [dependency] of dependencySpecs) {
        if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(dependency)) throw new Error('desktop development: invalid community dependency')
      }
      if (packages.some(pkg => pkg.name === name)) throw new Error(`desktop development: duplicate community package ${name}`)
      // Check the actual staged clients before replacing the project. A stale dependency hoist cannot supply them.
      if ((source === DESKTOP_MUSE_BOT_PACKAGE || source === DESKTOP_DEEP_VIEW_PACKAGE)
        && (name !== source || !statSync(join(directory, 'client.js'), { throwIfNoEntry: false })?.isFile())) {
        throw new Error(`${composition}: missing ${source}/client.js in the pinned Bot archive`)
      }
      if (composition === 'cloud-bot' && CLOUD_BOT_SOURCES.some(candidate => candidate === source)) {
        additionalBundles.push(name)
      }
      packages.push({ directory, name, version: pin.version, dependencySpecs, dependencies: [] })
    }
    const community = new Map(packages.map(pkg => [pkg.name, pkg]))
    if (community.has(DESKTOP_MUSE_BOT_PACKAGE) !== community.has(DESKTOP_DEEP_VIEW_PACKAGE)) {
      throw new Error(`${composition}: ds-bot and deep-view must come from the same pinned batch`)
    }
    for (const pkg of packages) {
      for (const [dependency, version] of pkg.dependencySpecs) {
        const sibling = community.get(dependency)
        if (sibling !== undefined) {
          if (!satisfies(sibling.version, version)) {
            throw new Error(`desktop development: incompatible pinned community dependency ${dependency}@${version}; batch contains ${sibling.version}`)
          }
          pkg.dependencies.push([dependency, join(destinationModules, dependency)])
          continue
        }
        // pnpm hoists transitive packages into dependencyDir; a direct dependency of the checkout root (koffi in a
        // fresh install) is linked only in the root's own node_modules.
        const tool = join(sourceRoot, 'toolchain', 'node_modules', dependency)
        const hoisted = join(options.dependencyDir, dependency)
        const direct = join(options.repositoryRoot, 'node_modules', dependency)
        const target = !dependency.startsWith('@deepseek-ai/') && existsSync(tool) ? tool
          : existsSync(hoisted) || !existsSync(direct) ? hoisted : direct
        if (!existsSync(target) || !satisfies(readManifest(join(target, 'package.json')).version ?? '', version)) {
          throw new Error(`desktop development: missing pinned community dependency ${dependency}@${version}; run pnpm run dev:desktop`)
        }
        pkg.dependencies.push([dependency, target])
      }
    }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }

  try {
    removeOwnedPath(options.projectDir)
    createDevelopmentProjectMetadata(options.projectDir, options.release, additionalBundles)
    chmodSync(options.projectDir, 0o700)
    mkdirSync(destinationModules, { recursive: true })
    const names = [
      ...mirrorDependencyLinks(options.dependencyDir, destinationModules, [
        ...(composition === 'desktop' ? DESKTOP_ARCHIVED_UI_PACKAGES : []),
        DESKTOP_MUSE_BOT_PACKAGE, DESKTOP_DEEP_VIEW_PACKAGE,
      ]),
      ...mirrorWorkspaceDependencies([options.cliDir, options.hostDir], destinationModules),
    ]
    const dshLink = join(destinationModules, '@deepseek-ai', 'dsh')
    removeOwnedPath(dshLink)
    linkDirectory(options.cliDir, dshLink)
    const hostLink = join(destinationModules, '@deepseek-ai', 'dsh-desktop-host')
    removeOwnedPath(hostLink)
    linkDirectory(options.hostDir, hostLink)
    for (const pkg of packages) {
      const destination = join(destinationModules, pkg.name)
      removeOwnedPath(destination)
      mkdirSync(dirname(destination), { recursive: true })
      renameSync(pkg.directory, destination)
    }
    for (const pkg of packages) {
      const destination = join(destinationModules, pkg.name)
      for (const [dependency, target] of pkg.dependencies) linkDirectory(target, join(destination, 'node_modules', dependency))
    }
    const manifestPath = join(options.projectDir, 'package.json')
    const metadata = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
    for (const pkg of packages) metadata.dependencies[pkg.name] = pkg.version
    writeFileSync(`${manifestPath}.tmp`, `${JSON.stringify(metadata, undefined, 2)}\n`)
    renameSync(`${manifestPath}.tmp`, manifestPath)
    const sharedPackages = [...new Set([...names, '@deepseek-ai/dsh', '@deepseek-ai/dsh-desktop-host'])].flatMap((name) => {
      const manifest = readManifest(join(destinationModules, name, 'package.json'))
      return typeof manifest.version === 'string' ? [{ name, version: manifest.version, path: `node_modules/${name}` }] : []
    })
    const runtime: DesktopRuntimeDescriptor = { schemaVersion: 1, release: options.release,
      ...desktopTargetPlatform(options.target), sharedPackages, files: [] }
    writeFileSync(join(options.projectDir, DESKTOP_RUNTIME_FILE), `${JSON.stringify(runtime, undefined, 2)}\n`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return options.projectDir
}
