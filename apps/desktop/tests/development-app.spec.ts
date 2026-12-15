/** Cold-start launcher preserves workspace paths without evaluating shell syntax. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { developmentLauncher, developmentProtocolUrlTypes } from '../scripts/development-app.ts'
import { developmentStorage } from '../src/development-storage.ts'
import { developmentLaunchEnvironment } from '../src/development-muse-origin.ts'

it.skipIf(process.platform === 'win32')('passes literal workspace paths and cold-start settings to Electron', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-development-app-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const bundle = join(root, "Harness ' $(false).app")
  const binary = join(bundle, 'Contents', 'MacOS', 'Electron')
  mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$DSH_HOME" "$DSH_DESKTOP_DEV_APP" "$DSH_DESKTOP_DEV_REGISTER_PROTOCOL" "$DSH_DESKTOP_OPEN_DEVTOOLS" "$DSH_DESKTOP_PRIMARY_RUNTIME_DIR" "$DSH_DESKTOP_BYTEVC2_RUNTIME_DIR" "$MUSE_BASE_URL" "${DSH_MUSE_DEV_TEST_ORIGIN-unset}" "$@"\n', { mode: 0o755 })
  const launcher = join(root, 'launcher')
  const home = join(root, "home ' $(false)")
  writeFileSync(launcher, developmentLauncher({ electron: binary, appRoot: root, directory: root,
    home, museHome: home, productVersion: '1.2.8', userData: join(root, 'browser data'), primaryRuntime: join(root, 'primary runtime'),
    bytevc2Runtime: join(root, "decoder ' $(false)"), mainPort: 9229, rendererPort: 9222, hostPort: 9230,
    openDevtools: '0', registerProtocol: '0' }, bundle))
  const result = execFileSync('/bin/sh', [launcher, '--test-launch-argument'], {
    encoding: 'utf8', env: { ...process.env, DSH_DESKTOP_DEV_REGISTER_PROTOCOL: '1', DSH_DESKTOP_BYTEVC2_RUNTIME_DIR: '/stale-parent-decoder',
      MUSE_BASE_URL: 'http://127.0.0.1:29388', DSH_MUSE_DEV_TEST_ORIGIN: 'http://127.0.0.1:29388' },
  })
  expect(result.trimEnd().split('\n')).toEqual([home, '1', '0', '0', join(root, 'primary runtime'), join(root, "decoder ' $(false)"), 'https://dev.muse.aigc-pipeline.cn', 'unset', '--inspect=127.0.0.1:9229',
    '--remote-debugging-port=9222', `--user-data-dir=${join(root, 'browser data')}`, root, '--test-launch-argument'])
})

const options = { electron: '/electron', appRoot: '/app', directory: '/development', home: '/home', museHome: '/muse-home', productVersion: '1.2.8', userData: '/browser',
  primaryRuntime: '/runtime', mainPort: 9229, rendererPort: 9222, hostPort: 9230, openDevtools: '0' }

it('keeps inherited product homes and browser data out of the development launcher', () => {
  expect(developmentStorage('/checkout/development', { DSH_HOME: '/product', MUSE_HOME: '/product', DSH_DESKTOP_USER_DATA_DIR: '/product-browser' }, '/mock-user', 'darwin'))
    .toEqual({ home: '/checkout/development/home', userData: '/checkout/development/electron-user-data' })
  expect(developmentStorage('/checkout/development', { DSH_DESKTOP_DEV_HOME: '/dev-home', DSH_DESKTOP_DEV_USER_DATA_DIR: '/dev-browser' }, '/mock-user', 'darwin'))
    .toEqual({ home: '/dev-home', userData: '/dev-browser' })
})

it('refuses installed Muse directories and symlink aliases without changing existing data', () => {
  const root = mkdtempSync(join(tmpdir(), 'muse-dev-paths-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const userHome = join(root, 'user'), installed = join(userHome, '.muse')
  const browser = join(userHome, 'Library', 'Application Support', 'muse-med')
  mkdirSync(installed, { recursive: true })
  mkdirSync(browser, { recursive: true })
  writeFileSync(join(installed, 'keep'), 'fixture')
  const alias = join(root, 'alias')
  symlinkSync(installed, alias, 'junction')
  for (const environment of [
    { DSH_DESKTOP_DEV_HOME: installed },
    { DSH_DESKTOP_DEV_HOME: join(alias, 'new') },
    { DSH_DESKTOP_DEV_USER_DATA_DIR: browser },
    { MUSE_MED_HOME: join(root, 'custom-product'), DSH_DESKTOP_DEV_HOME: join(root, 'custom-product') },
  ]) {
    expect(() => developmentStorage(join(root, 'dev'), environment, userHome, 'darwin')).toThrow(/separate from installed Muse data/u)
  }
  expect(readFileSync(join(installed, 'keep'), 'utf8')).toBe('fixture')
})

it('retains protocol registration by default in the persisted launcher and bundle', () => {
  expect(developmentLauncher(options, '/bundle')).toContain("export DSH_DESKTOP_DEV_REGISTER_PROTOCOL='1'")
  expect(developmentProtocolUrlTypes()).toEqual([
    { CFBundleURLName: 'muse-med', CFBundleURLSchemes: ['dsh'], CFBundleTypeRole: 'Viewer' },
  ])
})

it.each(['0', '1'])('retains explicit protocol registration %s without the parent shell', (registerProtocol) => {
  expect(developmentLauncher({ ...options, registerProtocol }, '/bundle')).toContain(`export DSH_DESKTOP_DEV_REGISTER_PROTOCOL='${registerProtocol}'`)
  expect(developmentProtocolUrlTypes(registerProtocol)).toEqual(registerProtocol === '0' ? [] : developmentProtocolUrlTypes())
})

it.each(['', 'true', 'false', '2', ' 0', '0\nprivate-input'])('rejects invalid persisted protocol registration without echoing its contents: %j', (registerProtocol) => {
  for (const build of [() => developmentLauncher({ ...options, registerProtocol }, '/bundle'), () => developmentProtocolUrlTypes(registerProtocol)]) {
    expect(build).toThrow(/^DSH_DESKTOP_DEV_REGISTER_PROTOCOL must be 0 or 1$/)
  }
})

it('pins the development service in the persisted launcher', () => {
  expect(developmentLauncher(options, '/bundle')).toContain("export MUSE_BASE_URL='https://dev.muse.aigc-pipeline.cn'")
  expect(developmentLauncher(options, '/bundle')).toContain('unset DSH_MUSE_DEV_TEST_ORIGIN')
})

it.each([undefined, 'https://dev.muse.aigc-pipeline.cn', 'https://muse.aigc-pipeline.cn', 'http://127.0.0.1:8080'])(
  'ignores a generic inherited Muse origin during normal development launch: %s', (MUSE_BASE_URL) => {
    expect(developmentLaunchEnvironment({ MUSE_BASE_URL }).MUSE_BASE_URL).toBe('https://dev.muse.aigc-pipeline.cn')
    expect(developmentLaunchEnvironment({ MUSE_BASE_URL, DSH_MUSE_DEV_TEST_ORIGIN: 'http://127.0.0.1:8080' }).DSH_MUSE_DEV_TEST_ORIGIN)
      .toBeUndefined()
  })
