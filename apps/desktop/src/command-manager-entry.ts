/** Private command-management worker; macOS mutation targets are fixed before elevation. */

import { spawn } from 'node:child_process'
import { dirname, join, posix, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CommandInstallationError, inspectFileCommand, installFileCommand, removeFileCommand, type FileCommandInstallation } from './command-installation.ts'
import { museCommandFile } from './muse-command.ts'

const [operation, expected, command = 'dsh', museLauncher] = process.argv.slice(2)
const fingerprint = expected ?? ''
const resources = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
// This dedicated worker writes public command ownership metadata, not user secrets.
if (process.platform === 'darwin') process.umask(0o022)

/**
 * The muse launcher Desktop named, accepted only as a normalized launcher path below a product home.
 * @param value - Launcher argument from the Desktop shell.
 * @returns The launcher path.
 */
function museLauncherPath(value: string | undefined): string {
  const path = process.platform === 'win32' ? win32 : posix
  if (value === undefined || !path.isAbsolute(value) || path.normalize(value) !== value
    || museCommandFile(path.dirname(path.dirname(value)), process.platform) !== value) {
    throw new CommandInstallationError('EINVAL', 'Invalid muse launcher location.')
  }
  return value
}

try {
  if (!['inspect', 'install', 'remove'].includes(operation ?? '')) throw new CommandInstallationError('EINVAL', 'Invalid command-management operation.')
  if (operation !== 'inspect' && !/^[a-f0-9]{64}$/u.test(fingerprint)) throw new CommandInstallationError('EINVAL', 'Missing command confirmation.')
  if (command !== 'dsh' && command !== 'muse') throw new CommandInstallationError('EINVAL', 'Invalid command name.')
  if (process.platform === 'darwin') {
    const linkHelper = join(resources, 'runtime', 'cli', 'link-entry')
    const options: FileCommandInstallation = command === 'muse'
      ? { destination: '/usr/local/bin/muse', launcher: museLauncherPath(museLauncher), linkHelper, receipt: '.muse-desktop-command.json' }
      : { destination: '/usr/local/bin/dsh', launcher: join(resources, 'runtime', 'cli', 'bin', 'dsh'), linkHelper, receipt: '.dsh-desktop-command.json' }
    const state = operation === 'inspect' ? await inspectFileCommand(options)
      : operation === 'install' ? await installFileCommand(options, fingerprint) : await removeFileCommand(options, fingerprint)
    process.stdout.write(JSON.stringify({ ok: true, state }) + '\n')
  } else if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR
    if (systemRoot === undefined) throw new CommandInstallationError('ENOENT', 'Windows system directory is unavailable.')
    const directory = command === 'muse' ? win32.dirname(museLauncherPath(museLauncher)) : join(resources, 'runtime', 'cli', 'bin')
    const child = spawn(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(resources, 'runtime', 'cli', 'command-path.ps1')],
      { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    child.stdout.pipe(process.stdout)
    const exited = new Promise<number | null>((accept, reject) => {
      child.once('error', reject)
      child.once('close', accept)
    })
    child.stdin.end(JSON.stringify({ operation, expected, command, directory }))
    process.exitCode = await exited ?? 1
  } else {
    throw new CommandInstallationError('EUNSUPPORTED', 'Command installation is supported on macOS and Windows.')
  }
} catch (error) {
  // osascript preserves stdout only when the command exits successfully; the response owns operation failures.
  process.stdout.write(JSON.stringify({
    ok: false,
    code: error instanceof CommandInstallationError ? error.code : (error as NodeJS.ErrnoException).code ?? 'EIO',
    message: error instanceof Error ? error.message : 'Command management failed.',
  }) + '\n')
}
