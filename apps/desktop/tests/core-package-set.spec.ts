import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { load } from 'js-yaml'
import { createRuntimeProjectMetadata } from '../src/project-manager.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import {
  DESKTOP_PACKAGES_DIR,
  DESKTOP_PACKAGE_SET_FILE,
  desktopCorePackageOverrides,
  desktopDshPackageSpec,
  parseDesktopCorePackageSet,
  verifyDesktopCoreLockfile,
  verifyDesktopCorePackageSet,
  type DesktopCorePackageRecord,
} from '../src/core-package-set.ts'

const roots: string[] = []

function record(name: string, file: string, body: Buffer, version = '1.2.3'): DesktopCorePackageRecord {
  return {
    name,
    version,
    file,
    bytes: body.byteLength,
    integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
  }
}

function packageSetProject(): {
  root: string
  dsh: DesktopCorePackageRecord
  base: DesktopCorePackageRecord
  host: DesktopCorePackageRecord
} {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-package-set-'))
  roots.push(root)
  const packageDir = join(root, DESKTOP_PACKAGES_DIR)
  mkdirSync(packageDir)
  const dshBody = Buffer.from('dsh')
  const baseBody = Buffer.from('base')
  const hostBody = Buffer.from('host')
  const dsh = record('@deepseek-ai/dsh', 'dsh.tgz', dshBody)
  const base = record('@deepseek-ai/dsh-base', 'dsh-base.tgz', baseBody)
  const host = record('@deepseek-ai/dsh-desktop-host', 'dsh-desktop-host.tgz', hostBody)
  writeFileSync(join(packageDir, dsh.file), dshBody)
  writeFileSync(join(packageDir, base.file), baseBody)
  writeFileSync(join(packageDir, host.file), hostBody)
  writeFileSync(join(root, DESKTOP_PACKAGE_SET_FILE), `${JSON.stringify({
    schemaVersion: 1,
    packages: [dsh, base, host],
  })}\n`)
  return { root, dsh, base, host }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop core package set', () => {
  it.each([false, true])('grants build permission only to reviewed native dependencies with an artifact pin: %s', (pinned) => {
    const { root, dsh, base, host } = packageSetProject()
    if (pinned) {
      const body = Buffer.from('subprocess-local')
      const native = record('@deepseek-ai/dsh-subprocess-local', 'subprocess-local.tgz', body)
      writeFileSync(join(root, DESKTOP_PACKAGES_DIR, native.file), body)
      writeFileSync(join(root, DESKTOP_PACKAGE_SET_FILE), JSON.stringify({ schemaVersion: 1, packages: [dsh, base, host, native] }))
    }
    createRuntimeProjectMetadata(root, { schemaVersion: 1, version: '1.2.3', hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.17.0', pnpmVersion: '11.7.0' })
    const workspace: unknown = load(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))
    // pnpm 11 rejects unapproved builds by default; this file never disables that policy.
    expect(workspace).not.toHaveProperty('strictDepBuilds')
    expect(workspace).not.toHaveProperty('dangerouslyAllowAllBuilds')
    expect(workspace).toHaveProperty('allowBuilds', {
      'node-pty': true, koffi: true, 'fs-ext': true,
      [pinned ? '@deepseek-ai/dsh-subprocess-local@file:desktop-packages/subprocess-local.tgz' : '@deepseek-ai/dsh-subprocess-local']: true,
      '@google/genai': false, protobufjs: false, 'node-addon-require-builtin': false,
      'tos-crc64-js@0.0.1': false, '@whiskeysockets/baileys@7.0.0-rc14': false,
    })
  })

  it('pins the direct dsh dependency and every internal package to local tarballs', () => {
    const { root } = packageSetProject()
    const packageSet = verifyDesktopCorePackageSet(root, '1.2.3')
    expect(desktopDshPackageSpec(packageSet)).toBe('file:./desktop-packages/dsh.tgz')
    expect(desktopCorePackageOverrides(packageSet)).toEqual({
      '@deepseek-ai/dsh': 'file:./desktop-packages/dsh.tgz',
      '@deepseek-ai/dsh-base': 'file:./desktop-packages/dsh-base.tgz',
      '@deepseek-ai/dsh-desktop-host': 'file:./desktop-packages/dsh-desktop-host.tgz',
    })
  })

  it('rejects version drift, descriptor disorder, corruption, and extra files', () => {
    const { root, dsh, base, host } = packageSetProject()
    expect(() => verifyDesktopCorePackageSet(root, '2.0.0')).toThrow(/does not match Desktop/u)
    expect(() => parseDesktopCorePackageSet({
      schemaVersion: 1,
      packages: [dsh, base, { ...host, version: '2.0.0' }],
    }, '1.2.3')).toThrow(/dsh-desktop-host@2\.0\.0 does not match Desktop 1\.2\.3/u)
    expect(() => parseDesktopCorePackageSet({ schemaVersion: 1, packages: [base, dsh, host] }))
      .toThrow(/sorted by name/u)
    writeFileSync(join(root, DESKTOP_PACKAGES_DIR, dsh.file), 'changed')
    expect(() => verifyDesktopCorePackageSet(root, '1.2.3')).toThrow(/integrity check failed/u)
    writeFileSync(join(root, DESKTOP_PACKAGES_DIR, 'extra.tgz'), '')
    expect(() => verifyDesktopCorePackageSet(root, '1.2.3')).toThrow(/does not match its descriptor/u)
  })

  it('rejects registry resolutions for names supplied by the local package set', () => {
    const dsh = record('@deepseek-ai/dsh', 'dsh.tgz', Buffer.from('dsh'))
    const host = record('@deepseek-ai/dsh-desktop-host', 'host.tgz', Buffer.from('host'))
    const packageSet = parseDesktopCorePackageSet({ schemaVersion: 1, packages: [dsh, host] })
    expect(() => {
      verifyDesktopCoreLockfile(
        "packages:\n  '@deepseek-ai/dsh@file:desktop-packages/dsh.tgz':\n    resolution: {}\n",
        packageSet,
      )
    }).not.toThrow()
    expect(() => {
      verifyDesktopCoreLockfile(
        "packages:\n  '@deepseek-ai/dsh@1.2.3':\n    resolution: {integrity: sha512-registry}\n",
        packageSet,
      )
    }).toThrow(/outside the local package set/u)
  })

  it('uses the two reviewed Bot tarballs without registry substitutions', () => {
    const { root, dsh, base, host } = packageSetProject()
    const plugins = ['deep-view', 'ds-bot'].map((name) => {
      const file = `${name}.tgz`
      writeFileSync(join(root, DESKTOP_PACKAGES_DIR, file), name)
      return record(name, file, Buffer.from(name), '0.1.0')
    })
    writeFileSync(join(root, DESKTOP_PACKAGE_SET_FILE), JSON.stringify({ schemaVersion: 1, packages: [dsh, base, host, ...plugins] }))
    const packageSet = verifyDesktopCorePackageSet(root, '1.2.3')
    for (const { name, file, version } of plugins) {
      expect(desktopCorePackageOverrides(packageSet)[name]).toBe(`file:./desktop-packages/${file}`)
      expect(() => { verifyDesktopCoreLockfile(`packages:\n  ${name}@file:desktop-packages/${file}: {}\n`, packageSet) }).not.toThrow()
      expect(() => { verifyDesktopCoreLockfile(`packages:\n  ${name}@${version}: {}\n`, packageSet) }).toThrow('outside the local package set')
    }
  })

  it('rejects reused package sets and indirect lockfile resolutions that restore archived interfaces', () => {
    const { root, dsh, base, host } = packageSetProject()
    const packageSet = verifyDesktopCorePackageSet(root, '1.2.3')
    const archived = record('muse-bot', 'muse-bot.tgz', Buffer.from('bot'))
    writeFileSync(join(root, DESKTOP_PACKAGES_DIR, archived.file), 'bot')
    writeFileSync(join(root, DESKTOP_PACKAGE_SET_FILE), JSON.stringify({ schemaVersion: 1, packages: [dsh, base, host, archived] }))
    expect(() => verifyDesktopCorePackageSet(root, '1.2.3')).toThrow('archived UI muse-bot')
    for (const key of ["'@nagi-ovo/dsh-visualize@1.0.0'", 'muse-bot@file:plugins/old.tgz', '"muse-cut@1.0.0"']) {
      expect(() => { verifyDesktopCoreLockfile(`packages:\n  ${key}: {}\n`, packageSet) }).toThrow('lockfile resolved archived UI')
    }
    expect(() => { verifyDesktopCoreLockfile('packages:\n  muse-bot-custom@1.0.0: {}\n', packageSet) }).not.toThrow()
  })
})
