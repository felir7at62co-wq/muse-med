/** The `muse` command a packaged Muse writes into its product home at each start, for its own shells and terminal tabs. */

import { readFile } from 'node:fs/promises'
import { dirname, join, win32 } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** Use the packaged Desktop CLI to launch the Muse profile, including the Muse console commands. */
const ENTRY = ['node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'] as const
/** The sign-in muse-account saves below the product home, which the command reads unless `MUSE_SESSION_FILE` names another. */
const SESSION = ['muse-account', 'session.json'] as const

/** What one installation's launcher runs. */
export interface MuseCommandInstallation {
  /** Product home, such as `~/.muse`; the launcher goes in its `bin` folder. */
  readonly productHome: string
  /** The Electron executable, run in Node mode. */
  readonly executable: string
  /** Desktop runtime directory holding the bundled workspace packages (`app.asar/dsh`). */
  readonly runtimeDir: string
  /** The Muse release, which `muse --version` prints. */
  readonly version: string
  readonly platform: NodeJS.Platform
}

/** One launcher file and the folder that goes on PATH. */
export interface MuseCommandLauncher {
  readonly directory: string
  readonly file: string
  readonly content: string
}

/**
 * The launcher file below one product home: `bin/muse`, or `bin\muse.cmd` on Windows.
 * @param productHome - Product home, such as `~/.muse`.
 * @param platform - The operating system, which decides the file name and path syntax.
 * @returns The absolute launcher path.
 */
export function museCommandFile(productHome: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? win32.join(productHome, 'bin', 'muse.cmd') : join(productHome, 'bin', 'muse')
}

/** A POSIX shell word that keeps every character literal. */
const shellWord = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

/**
 * Text for a cmd.exe batch line: Windows paths cannot hold `"`, and `%` is doubled so no variable expands.
 * @param value - The path or value.
 * @returns The text, to be placed inside double quotes.
 */
function cmdText(value: string): string {
  if (value.includes('"') || /[\r\n]/u.test(value)) throw new Error(`muse command: a launcher value cannot contain quotes or line breaks: ${value}`)
  return value.replaceAll('%', '%%')
}

/**
 * Launch the Muse profile with this installation's Electron in Node mode. The profile receives the installation's
 * product home and release even when the caller selects another sign-in with `MUSE_SESSION_FILE`.
 * @param installation - Paths and release of the running Muse.
 * @returns The folder, the file and its content.
 */
export function museCommandLauncher(installation: MuseCommandInstallation): MuseCommandLauncher {
  const file = museCommandFile(installation.productHome, installation.platform)
  if (installation.platform === 'win32') {
    const entry = win32.join(installation.runtimeDir, ...ENTRY)
    return {
      directory: win32.dirname(file),
      file,
      content: [
        '@echo off',
        ':: Written by Muse at each start; edits do not last.',
        'setlocal DisableDelayedExpansion',
        `if not defined MUSE_SESSION_FILE set "MUSE_SESSION_FILE=${cmdText(win32.join(installation.productHome, ...SESSION))}"`,
        `set "MUSE_PRODUCT_HOME=${cmdText(installation.productHome)}"`,
        'set "ELECTRON_RUN_AS_NODE=1"',
        `set "MUSE_VERSION=${cmdText(installation.version)}"`,
        `"${cmdText(installation.executable)}" --expose-internals "${cmdText(entry)}" --profile muse -- %*`,
        'exit /b %errorlevel%',
        '',
      ].join('\r\n'),
    }
  }
  const entry = join(installation.runtimeDir, ...ENTRY)
  return {
    directory: dirname(file),
    file,
    content: [
      '#!/bin/sh',
      '# Written by Muse at each start; edits do not last.',
      `[ -n "\${MUSE_SESSION_FILE:-}" ] || MUSE_SESSION_FILE=${shellWord(join(installation.productHome, ...SESSION))}`,
      'export MUSE_SESSION_FILE',
      `export MUSE_PRODUCT_HOME=${shellWord(installation.productHome)}`,
      `ELECTRON_RUN_AS_NODE=1 MUSE_VERSION=${shellWord(installation.version)} exec ${shellWord(installation.executable)} --expose-internals ${shellWord(entry)} --profile muse -- "$@"`,
      '',
    ].join('\n'),
  }
}

/**
 * Write the launcher when its content changed; an unchanged launcher is left alone.
 * @param launcher - The launcher {@link museCommandLauncher} built.
 * @returns Whether the file was written.
 */
export async function writeMuseCommand(launcher: MuseCommandLauncher): Promise<boolean> {
  let current: string | undefined
  try {
    current = await readFile(launcher.file, 'utf8')
  } catch (error) {
    // A missing launcher is written below; any other read failure surfaces from the write.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (current === launcher.content) return false
  await writeFileAtomic(launcher.file, launcher.content, { mode: 0o755, dirMode: 0o755 })
  return true
}

/**
 * The environment with the launcher's folder first on PATH, under the name the environment already uses for it
 * (Windows environments may spell it `Path`).
 * @param environment - The Host's environment.
 * @param directory - The launcher's folder.
 * @param platform - The operating system, which decides the PATH separator and name matching.
 * @returns A new environment; the folder appears once.
 */
export function withMuseCommandPath(environment: NodeJS.ProcessEnv, directory: string, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const separator = platform === 'win32' ? ';' : ':'
  const name = platform === 'win32' ? Object.keys(environment).find(key => key.toUpperCase() === 'PATH') ?? 'Path' : 'PATH'
  const rest = (environment[name] ?? '').split(separator).filter(entry => entry !== '' && entry !== directory)
  return { ...environment, [name]: [directory, ...rest].join(separator) }
}
