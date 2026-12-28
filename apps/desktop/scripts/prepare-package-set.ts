/** Select and copy the local npm tarball closures that supply Desktop dsh and its private Host. */

import { createHash } from 'node:crypto'
import {
  constants,
  copyFileSync,
  globSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import * as yaml from 'js-yaml'
import {
  DESKTOP_ARCHIVED_UI_PACKAGES,
  DESKTOP_BOT_RUNTIME_FILES,
  DESKTOP_DRAMA_SKILLS_PACKAGE,
  DESKTOP_DRAMA_SKILL_RUNTIME_FILES,
  DESKTOP_CODEX_PACKAGE,
  DESKTOP_CODEX_RUNTIME_FILES,
  DESKTOP_FEISHU_PACKAGE,
  DESKTOP_FEISHU_RUNTIME_FILES,
  DESKTOP_HOST_PACKAGE,
  DESKTOP_HOST_RUNTIME_FILES,
  DESKTOP_PACKAGES_DIR,
  DESKTOP_PACKAGE_SET_FILE,
  DESKTOP_SOURCE_PLUGINS,
  parseDesktopCorePackageSet,
  type DesktopCorePackageRecord,
} from '../src/core-package-set.ts'
import { packedManifest, tarballFiles } from '../../../scripts/release/tarball.ts'
import { desktopTargetPlatform, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'

const DSH_PACKAGE = '@deepseek-ai/dsh'
const ROOT_PACKAGES = [DSH_PACKAGE, DESKTOP_HOST_PACKAGE] as const
const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')

const REQUIRED_DEPENDENCY_SECTIONS = ['dependencies', 'peerDependencies'] as const
const OPTIONAL_DEPENDENCY_SECTION = 'optionalDependencies'

/** Packed package information needed to form the local Desktop closure. */
export interface PackedDesktopPackage {
  readonly tarball: string
  readonly manifest: Readonly<Record<string, unknown>>
}

function supportsTarget(manifest: Readonly<Record<string, unknown>>, field: 'os' | 'cpu', target: string): boolean {
  const values = manifest[field]
  if (values === undefined) return true
  if (!Array.isArray(values) || !values.every((value): value is string => typeof value === 'string')) {
    throw new Error(`desktop package set: ${String(manifest.name)} has invalid ${field}`)
  }
  if (values.includes(`!${target}`)) return false
  return values.length === 0 || (values.length === 1 && values[0] === 'any') || values.includes(target)
    || values.every(value => value.startsWith('!'))
}

function dependencies(manifest: Readonly<Record<string, unknown>>, section: string): [string, unknown][] {
  const value = manifest[section]
  if (value === undefined) return []
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`desktop package set: ${String(manifest.name)} has invalid ${section}`)
  }
  return Object.keys(value).sort().map(name => [name, Reflect.get(value, name)])
}

function isOptionalPeer(manifest: Readonly<Record<string, unknown>>, name: string): boolean {
  const metadata = manifest.peerDependenciesMeta
  if (metadata === undefined) return false
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error(`desktop package set: ${String(manifest.name)} has invalid peerDependenciesMeta`)
  }
  const entry: unknown = Reflect.get(metadata, name)
  if (entry === undefined) return false
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`desktop package set: ${String(manifest.name)} has invalid peer metadata for ${name}`)
  }
  return Reflect.get(entry, 'optional') === true
}

/**
 * Select required workspace dependencies rooted at dsh and its private Host.
 * Optional peers need another root; npm resolves external packages.
 * Reads the repository workspace manifest and package manifests to distinguish required local packages from npm-resolved externals.
 * @param available - Packed packages indexed by package name.
 * @param target - Platform and architecture of the installer payload.
 * @param additionalRoots - Required source-built plugin roots; absent tarballs fail instead of using registry packages.
 * @returns Selected packages sorted by name.
 */
export function selectDesktopPackageClosure(
  available: ReadonlyMap<string, PackedDesktopPackage>,
  target: ReturnType<typeof desktopTargetPlatform>,
  additionalRoots: readonly string[] = [],
): PackedDesktopPackage[] {
  const workspace = yaml.load(readFileSync(join(REPOSITORY_ROOT, 'pnpm-workspace.yaml'), 'utf8')) as { packages: string[] }
  const workspaceNames = new Set(globSync(workspace.packages.map(pattern => `${pattern}/package.json`), { cwd: REPOSITORY_ROOT })
    .map(path => (JSON.parse(readFileSync(join(REPOSITORY_ROOT, path), 'utf8')) as { name: string }).name))
  const selected = new Map<string, PackedDesktopPackage>()
  const checkPackage = (name: string, owner: string, spec?: unknown): void => {
    const archived = DESKTOP_ARCHIVED_UI_PACKAGES.find(pkg => name === pkg
      || typeof spec === 'string' && (spec === `npm:${pkg}` || spec.startsWith(`npm:${pkg}@`)))
    if (archived) {
      throw new Error(`desktop package set: ${owner} references archived UI ${archived}`)
    }
  }
  const visit = (name: string): void => {
    if (selected.has(name)) return
    const packed = available.get(name)
    if (packed === undefined) throw new Error(`desktop package set: packed inputs omit required package ${name}`)
    selected.set(name, packed)
    for (const section of REQUIRED_DEPENDENCY_SECTIONS) {
      for (const [dependency, spec] of dependencies(packed.manifest, section)) {
        if (section === 'peerDependencies' && isOptionalPeer(packed.manifest, dependency)) continue
        checkPackage(dependency, name, spec)
        if (available.has(dependency)) visit(dependency)
        else if (workspaceNames.has(dependency)) {
          throw new Error(`desktop package set: ${name} requires unpacked package ${dependency}`)
        }
      }
    }
    for (const [dependency, spec] of dependencies(packed.manifest, OPTIONAL_DEPENDENCY_SECTION)) {
      checkPackage(dependency, name, spec)
      const optional = available.get(dependency)
      if (optional && supportsTarget(optional.manifest, 'os', target.platform)
        && supportsTarget(optional.manifest, 'cpu', target.arch)) visit(dependency)
    }
  }
  for (const name of [...ROOT_PACKAGES, ...additionalRoots]) {
    checkPackage(name, 'Desktop')
    if (!available.has(name)) throw new Error(`desktop package set: packed inputs omit ${name}`)
    visit(name)
  }
  return [...selected.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, packed]) => packed)
}

function packedPackages(inputs: readonly string[]): Map<string, PackedDesktopPackage> {
  const available = new Map<string, PackedDesktopPackage>()
  for (const input of inputs) {
    const tarballs = readdirSync(input).filter(file => file.endsWith('.tgz')).sort()
    if (tarballs.length === 0) throw new Error(`desktop package set: ${input} contains no tarballs`)
    for (const file of tarballs) {
      const tarball = join(input, file)
      const manifest = packedManifest(tarball)
      const name = manifest.name
      if (typeof name !== 'string' || name === '') throw new Error(`desktop package set: ${tarball} has no package name`)
      if (available.has(name)) throw new Error(`desktop package set: duplicate packed package ${name}`)
      available.set(name, { tarball, manifest })
    }
  }
  return available
}

/**
 * Require every private Host file used before the Desktop profile can pass its health check.
 * @param files - Tarball paths rooted at `package/`.
 * @returns Nothing.
 */
export function assertDesktopHostPackageFiles(files: readonly string[]): void {
  if (files.some(file => file.startsWith('package/muse-cut-card/'))) {
    throw new Error('desktop package set: private Host includes archived editor muse-cut-card')
  }
  assertPackageFiles(DESKTOP_HOST_PACKAGE, DESKTOP_HOST_RUNTIME_FILES, files)
}

/**
 * Require shot-writing skills and the editable cut exporter from the drama resource tarball.
 * @param files - Tarball paths rooted at `package/`.
 * @returns Nothing.
 */
export function assertDesktopDramaSkillPackageFiles(files: readonly string[]): void {
  assertPackageFiles(DESKTOP_DRAMA_SKILLS_PACKAGE, DESKTOP_DRAMA_SKILL_RUNTIME_FILES, files)
}

/** Require the reviewed subscription account Host, Client and notices from its source-built tarball.
 * @param files - Tarball paths rooted at `package/`.
 * @returns Nothing.
 */
export function assertDesktopCodexPackageFiles(files: readonly string[]): void {
  assertPackageFiles(DESKTOP_CODEX_PACKAGE, DESKTOP_CODEX_RUNTIME_FILES, files)
}

/**
 * Require the Muse IM Host, native client and migration files.
 * @param files - Tarball paths rooted at `package/`.
 * @returns Nothing.
 */
export function assertDesktopFeishuPackageFiles(files: readonly string[]): void {
  assertPackageFiles(DESKTOP_FEISHU_PACKAGE, DESKTOP_FEISHU_RUNTIME_FILES, files)
}

function assertPackageFiles(name: string, required: readonly string[], files: readonly string[]): void {
  const available = new Set(files)
  const missing = required
    .map(file => `package/${file}`)
    .filter(file => !available.has(file))
  if (missing.length > 0) {
    throw new Error(`desktop package set: ${name} tarball omits required file(s): ${missing.join(', ')}`)
  }
}

/**
 * Prepare a package set from release tarball directories.
 * @param inputs - Release tarball directories.
 * @param output - Destination package-set directory.
 * @param target - Platform and architecture of the installer payload.
 */
export function prepareDesktopPackageSet(
  inputs: readonly string[], output: string, target: ReturnType<typeof desktopTargetPlatform>,
): void {
  const selected = selectDesktopPackageClosure(packedPackages(inputs), target, DESKTOP_SOURCE_PLUGINS)
  const host = selected.find(packed => packed.manifest.name === DESKTOP_HOST_PACKAGE)
  if (host === undefined) throw new Error(`desktop package set: selected closure omits ${DESKTOP_HOST_PACKAGE}`)
  assertDesktopHostPackageFiles(tarballFiles(host.tarball))
  const dramaSkills = selected.find(packed => packed.manifest.name === DESKTOP_DRAMA_SKILLS_PACKAGE)
  if (dramaSkills === undefined) throw new Error(`desktop package set: selected closure omits ${DESKTOP_DRAMA_SKILLS_PACKAGE}`)
  assertDesktopDramaSkillPackageFiles(tarballFiles(dramaSkills.tarball))
  const feishu = selected.find(packed => packed.manifest.name === DESKTOP_FEISHU_PACKAGE)
  if (feishu === undefined) throw new Error(`desktop package set: selected closure omits ${DESKTOP_FEISHU_PACKAGE}`)
  assertDesktopFeishuPackageFiles(tarballFiles(feishu.tarball))
  const codex = selected.find(packed => packed.manifest.name === DESKTOP_CODEX_PACKAGE)
  if (codex === undefined) throw new Error(`desktop package set: selected closure omits ${DESKTOP_CODEX_PACKAGE}`)
  assertDesktopCodexPackageFiles(tarballFiles(codex.tarball))
  for (const [name, required] of Object.entries(DESKTOP_BOT_RUNTIME_FILES)) {
    const plugin = selected.find(packed => packed.manifest.name === name)
    if (plugin === undefined) throw new Error(`desktop package set: selected closure omits ${name}`)
    assertPackageFiles(name, required, tarballFiles(plugin.tarball))
  }
  rmSync(output, { recursive: true, force: true })
  const packageDir = join(output, DESKTOP_PACKAGES_DIR)
  mkdirSync(packageDir, { recursive: true })
  const records: DesktopCorePackageRecord[] = selected.map((packed) => {
    const name = packed.manifest.name
    const version = packed.manifest.version
    if (typeof name !== 'string' || typeof version !== 'string') {
      throw new Error(`desktop package set: ${packed.tarball} has no package identity`)
    }
    const file = basename(packed.tarball)
    const destination = join(packageDir, file)
    copyFileSync(packed.tarball, destination, constants.COPYFILE_EXCL)
    const body = readFileSync(destination)
    return {
      name,
      version,
      file,
      bytes: statSync(destination).size,
      integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
    }
  })
  const packageSet = parseDesktopCorePackageSet({ schemaVersion: 1, packages: records })
  writeFileSync(join(output, DESKTOP_PACKAGE_SET_FILE), `${JSON.stringify(packageSet, undefined, 2)}\n`, { mode: 0o600 })
}

function main(): void {
  const buildPaths = resolveDesktopTargetBuildPaths()
  const defaultInputs = [
    buildPaths.packedDsh,
    buildPaths.packedVendor,
    buildPaths.packedLandlock,
  ]
  const { values } = parseArgs({
    options: { from: { type: 'string', multiple: true }, out: { type: 'string' } },
    allowPositionals: false,
  })
  const inputs = (values.from ?? defaultInputs).map(path => resolve(REPOSITORY_ROOT, path))
  const output = values.out === undefined ? buildPaths.packageSet : resolve(REPOSITORY_ROOT, values.out)
  prepareDesktopPackageSet(inputs, output, desktopTargetPlatform(resolveDesktopBuildTarget()))
  console.log(`desktop package set: prepared ${output}`)
}

if (import.meta.main) main()
