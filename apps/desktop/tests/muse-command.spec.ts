/** The `muse` launcher a packaged Muse writes at each start, and the PATH its Host's shells get. */
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { museCommandLauncher, withMuseCommandPath, writeMuseCommand } from '../src/muse-command.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'muse-command-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('runs the command with the installation\'s Electron in Node mode and names the release, quoting every path', () => {
  const launcher = museCommandLauncher({ productHome: "/Users/o'neil/.muse", executable: '/Applications/Muse App.app/Contents/MacOS/muse-med',
    runtimeDir: '/Applications/Muse App.app/Contents/Resources/app.asar/dsh', version: '1.3.0', platform: 'darwin' })
  expect(launcher.directory).toBe("/Users/o'neil/.muse/bin")
  expect(launcher.file).toBe("/Users/o'neil/.muse/bin/muse")
  expect(launcher.content).toBe([
    '#!/bin/sh',
    '# Written by Muse at each start; edits do not last.',
    "[ -n \"${MUSE_SESSION_FILE:-}\" ] || MUSE_SESSION_FILE='/Users/o'\\''neil/.muse/muse-account/session.json'",
    'export MUSE_SESSION_FILE',
    "ELECTRON_RUN_AS_NODE=1 MUSE_VERSION='1.3.0' exec '/Applications/Muse App.app/Contents/MacOS/muse-med'"
    + " '/Applications/Muse App.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-muse-account/lib/types/cli/bin.js' \"$@\"",
    '',
  ].join('\n'))
})

it('writes a batch file on Windows that expands no variable from a path', () => {
  const launcher = museCommandLauncher({ productHome: 'C:\\Users\\ben\\.muse', executable: 'C:\\Program Files\\Muse 100%\\muse-med.exe',
    runtimeDir: 'C:\\Program Files\\Muse 100%\\resources\\app.asar\\dsh', version: '1.3.0', platform: 'win32' })
  expect(launcher.file).toBe('C:\\Users\\ben\\.muse\\bin\\muse.cmd')
  expect(launcher.content.split('\r\n')).toEqual([
    '@echo off',
    ':: Written by Muse at each start; edits do not last.',
    'setlocal DisableDelayedExpansion',
    'if not defined MUSE_SESSION_FILE set "MUSE_SESSION_FILE=C:\\Users\\ben\\.muse\\muse-account\\session.json"',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "MUSE_VERSION=1.3.0"',
    '"C:\\Program Files\\Muse 100%%\\muse-med.exe" "C:\\Program Files\\Muse 100%%\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-muse-account\\lib\\types\\cli\\bin.js" %*',
    'exit /b %errorlevel%',
    '',
  ])
  expect(() => museCommandLauncher({ productHome: 'C:\\h', executable: 'C:\\a"b\\muse-med.exe', runtimeDir: 'C:\\r', version: '1', platform: 'win32' }))
    .toThrow('cannot contain quotes')
})

it('writes the launcher executable once and leaves an unchanged one alone', async () => {
  const launcher = museCommandLauncher({ productHome: join(root, 'home'), executable: '/e', runtimeDir: '/r', version: '1.3.0', platform: process.platform })
  expect(await writeMuseCommand(launcher)).toBe(true)
  expect(await readFile(launcher.file, 'utf8')).toBe(launcher.content)
  if (process.platform !== 'win32') expect((await stat(launcher.file)).mode & 0o777).toBe(0o755)
  expect(await writeMuseCommand(launcher)).toBe(false)
  const updated = museCommandLauncher({ productHome: join(root, 'home'), executable: '/e', runtimeDir: '/r', version: '1.3.1', platform: process.platform })
  expect(await writeMuseCommand(updated)).toBe(true)
  expect(await readFile(launcher.file, 'utf8')).toBe(updated.content)
})

it('puts the launcher folder first on PATH once, under the name the environment uses', () => {
  expect(withMuseCommandPath({ PATH: '/usr/bin:/h/.muse/bin:/bin', HOME: '/h' }, '/h/.muse/bin', 'darwin'))
    .toEqual({ PATH: '/h/.muse/bin:/usr/bin:/bin', HOME: '/h' })
  expect(withMuseCommandPath({}, '/h/.muse/bin', 'linux')).toEqual({ PATH: '/h/.muse/bin' })
  expect(withMuseCommandPath({ Path: 'C:\\Windows;C:\\Tools' }, 'C:\\h\\.muse\\bin', 'win32'))
    .toEqual({ Path: 'C:\\h\\.muse\\bin;C:\\Windows;C:\\Tools' })
})
