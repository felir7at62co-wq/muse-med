/** The `muse` launcher a packaged Muse writes at each start, and the PATH its Host's shells get. */
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
    "export MUSE_PRODUCT_HOME='/Users/o'\\''neil/.muse'",
    "ELECTRON_RUN_AS_NODE=1 MUSE_VERSION='1.3.0' exec '/Applications/Muse App.app/Contents/MacOS/muse-med'"
    + " --expose-internals '/Applications/Muse App.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' --profile muse -- \"$@\"",
    '',
  ].join('\n'))
})

it('writes a batch file on Windows that expands no variable from a path', () => {
  const launcher = museCommandLauncher({ productHome: 'C:\\Users\\ben %PATH% !name!\\.muse', executable: 'C:\\Program Files\\Muse 100%\\muse-med.exe',
    runtimeDir: 'C:\\Program Files\\Muse 100%\\resources\\app.asar\\dsh', version: '1.3.0', platform: 'win32' })
  expect(launcher.file).toBe('C:\\Users\\ben %PATH% !name!\\.muse\\bin\\muse.cmd')
  expect(launcher.content.split('\r\n')).toEqual([
    '@echo off',
    ':: Written by Muse at each start; edits do not last.',
    'setlocal DisableDelayedExpansion',
    'if not defined MUSE_SESSION_FILE set "MUSE_SESSION_FILE=C:\\Users\\ben %%PATH%% !name!\\.muse\\muse-account\\session.json"',
    'set "MUSE_PRODUCT_HOME=C:\\Users\\ben %%PATH%% !name!\\.muse"',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "MUSE_VERSION=1.3.0"',
    '"C:\\Program Files\\Muse 100%%\\muse-med.exe" --expose-internals "C:\\Program Files\\Muse 100%%\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" --profile muse -- %*',
    'exit /b %errorlevel%',
    '',
  ])
  expect(() => museCommandLauncher({ productHome: 'C:\\h', executable: 'C:\\a"b\\muse-med.exe', runtimeDir: 'C:\\r', version: '1', platform: 'win32' }))
    .toThrow('cannot contain quotes')
})

it.each([false, true])('forwards the profile, home and original arguments through the launcher (custom sign-in: %s)', async (custom) => {
  const windows = process.platform === 'win32'
  const cwd = await realpath(root)
  const productHome = join(cwd, "o'neil home")
  const runtimeDir = join(cwd, 'Muse App', 'app.asar', 'dsh')
  const launcher = museCommandLauncher({ productHome, executable: process.execPath, runtimeDir, version: '1.3.0', platform: process.platform })
  const entry = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  await mkdir(dirname(entry), { recursive: true })
  // Stand in for the packaged host. A launcher test must never load real settings or start an Agent.
  await writeFile(entry, [
    'const { ELECTRON_RUN_AS_NODE, MUSE_PRODUCT_HOME, MUSE_VERSION, MUSE_SESSION_FILE } = process.env',
    'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(),',
    '  internals: process.execArgv.includes("--expose-internals"), input: require("node:fs").readFileSync(0, "utf8"),',
    '  ELECTRON_RUN_AS_NODE, MUSE_PRODUCT_HOME, MUSE_VERSION, MUSE_SESSION_FILE }))',
    'process.stderr.write("fixture stderr")',
    'process.exitCode = 23',
    '',
  ].join('\n'))
  await writeMuseCommand(launcher)
  const args = custom ? ['run', '--json', '有 空格', '--', '', ...windows ? [] : ['"$HOME"', 'a\'b', '*']] : []
  const override = join(cwd, 'selected account.json')
  const options = {
    cwd,
    env: {
      ...windows ? { SystemRoot: process.env.SystemRoot } : {},
      MUSE_PRODUCT_HOME: join(cwd, 'old home'),
      MUSE_SESSION_FILE: custom ? override : '',
    },
    input: '输入样本\n',
    encoding: 'utf8' as const,
    timeout: 10_000,
  }
  const run = windows
    ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/v:off', '/s', '/c', `""${launcher.file}" ${args.map(arg => `"${arg}"`).join(' ')}"`],
      { ...options, windowsVerbatimArguments: true })
    : spawnSync(launcher.file, args, options)
  expect(run.error).toBeUndefined()
  expect(run.signal).toBeNull()
  expect(run.status, run.stderr).toBe(23)
  expect(run.stderr).toBe('fixture stderr')
  expect(JSON.parse(run.stdout)).toEqual({
    args: ['--profile', 'muse', '--', ...args],
    cwd,
    internals: true,
    input: options.input,
    ELECTRON_RUN_AS_NODE: '1',
    MUSE_PRODUCT_HOME: productHome,
    MUSE_VERSION: '1.3.0',
    MUSE_SESSION_FILE: custom ? override : join(productHome, 'muse-account', 'session.json'),
  })
})

it('writes the launcher executable once and leaves an unchanged one alone', async () => {
  const launcher = museCommandLauncher({ productHome: join(root, 'home'), executable: '/e', runtimeDir: '/r', version: '1.3.0', platform: 'darwin' })
  expect(await writeMuseCommand(launcher)).toBe(true)
  expect(await readFile(launcher.file, 'utf8')).toBe(launcher.content)
  if (process.platform !== 'win32') {
    // Fresh files respect the caller's umask, including private shells that prohibit group and other access.
    const reference = join(root, 'requested-mode')
    await writeFile(reference, '', { mode: 0o755 })
    const mode = (await stat(launcher.file)).mode & 0o777
    expect(mode).toBe((await stat(reference)).mode & 0o777)
    expect(mode & 0o100).toBe(0o100)
  }
  expect(await writeMuseCommand(launcher)).toBe(false)
  const updated = museCommandLauncher({ productHome: join(root, 'home'), executable: '/e', runtimeDir: '/r', version: '1.3.1', platform: 'darwin' })
  expect(await writeMuseCommand(updated)).toBe(true)
  expect(await readFile(launcher.file, 'utf8')).toContain("MUSE_VERSION='1.3.1'")
})

it('puts the launcher folder first on PATH once, under the name the environment uses', () => {
  expect(withMuseCommandPath({ PATH: '/usr/bin:/h/.muse/bin:/bin', HOME: '/h' }, '/h/.muse/bin', 'darwin'))
    .toEqual({ PATH: '/h/.muse/bin:/usr/bin:/bin', HOME: '/h' })
  expect(withMuseCommandPath({}, '/h/.muse/bin', 'linux')).toEqual({ PATH: '/h/.muse/bin' })
  expect(withMuseCommandPath({ Path: 'C:\\Windows;C:\\Tools' }, 'C:\\h\\.muse\\bin', 'win32'))
    .toEqual({ Path: 'C:\\h\\.muse\\bin;C:\\Windows;C:\\Tools' })
})
