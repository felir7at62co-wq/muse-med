/** Native command-management dialogs; only fixed installation locations reach the worker. */

import { execFile } from 'node:child_process'
import { isAbsolute, join, normalize, win32 } from 'node:path'
import { userInfo } from 'node:os'
import { promisify } from 'node:util'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { formatDesktopMessage, type DesktopMessages } from './locale.ts'
import type { UpdateDialogOptions } from './update-dialog.ts'

interface CommandState {
  fingerprint: string
  managed: boolean
  available: boolean
  destination: string
  launcher: string
  target?: string
  activeCommand?: string
  backup?: string
  preservedBackup?: string
  occupied: boolean
  selectionUnknown?: boolean
}

/** Data required to render one command-management decision. */
export interface CommandPresentation {
  readonly managed: boolean
  readonly available: boolean
  readonly destination: string
  readonly activeCommand?: string
  readonly target?: string
  readonly selectionUnknown?: boolean
}

/** A terminal command Desktop manages: its own `dsh`, or the `muse` launcher it writes into the product home. */
export type DesktopCommandName = 'dsh' | 'muse'

type DesktopCommand = { readonly name: 'dsh' } | { readonly name: 'muse'; readonly launcher: string }

/** Shell-owned access to installed resources, locale and native dialogs. */
export interface CommandManagerOptions {
  readonly resources: string
  /**
   * The muse launcher in the product home; undefined when this run has no product home, which happens only outside a
   * packaged application.
   */
  readonly museLauncher: string | undefined
  readonly isPackaged: boolean
  readonly isInstalledLocation: () => boolean
  readonly isInstalling: () => boolean
  readonly isQuitting: () => boolean
  readonly messages: () => DesktopMessages
  readonly show: (options: UpdateDialogOptions) => Promise<MessageBoxReturnValue>
}

class CommandWorkerError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseState(value: unknown, platform: NodeJS.Platform, name: DesktopCommandName): CommandState {
  if (!object(value) || typeof value.fingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(value.fingerprint)
    || typeof value.managed !== 'boolean' || typeof value.available !== 'boolean') throw new Error('Invalid command-manager response.')
  const destination = platform === 'win32' && typeof value.directory === 'string'
    ? join(value.directory, `${name}.cmd`) : value.destination
  const launcher = platform === 'win32' ? destination : value.launcher
  if (typeof destination !== 'string' || !isAbsolute(destination) || typeof launcher !== 'string' || !isAbsolute(launcher)) {
    throw new Error('Invalid command-manager locations.')
  }
  for (const name of ['target', 'activeCommand', 'backup', 'preservedBackup']) {
    if (value[name] !== undefined && value[name] !== null && typeof value[name] !== 'string') throw new Error('Invalid command-manager detail.')
  }
  return {
    fingerprint: value.fingerprint, managed: value.managed, available: value.available,
    destination, launcher,
    occupied: platform === 'win32' ? typeof value.activeCommand === 'string' : value.kind !== 'missing',
    ...typeof value.target === 'string' ? { target: value.target } : {},
    ...typeof value.activeCommand === 'string' ? { activeCommand: value.activeCommand } : {},
    ...typeof value.backup === 'string' ? { backup: value.backup } : {},
    ...typeof value.preservedBackup === 'string' ? { preservedBackup: value.preservedBackup } : {},
  }
}

function format(text: string, path: string): string { return text.replace('{path}', path) }

/**
 * The Desktop messages with one command's name in every command-management text.
 * @param messages - Current Desktop locale.
 * @param name - The command the dialogs manage.
 * @returns The same dictionary with each `{command}` placeholder replaced.
 */
export function commandMessages(messages: DesktopMessages, name: DesktopCommandName): DesktopMessages {
  const entries = Object.entries(messages).map(([key, text]) => [key, formatDesktopMessage(text, { command: name })])
  return Object.fromEntries(entries) as DesktopMessages
}

function sameCommand(left: string, right: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? win32.normalize(left).toLowerCase() === win32.normalize(right).toLowerCase() : normalize(left) === normalize(right)
}

/**
 * Describe installation state using Desktop-owned copy.
 * @param state - Observed link or PATH selection.
 * @param messages - Current Desktop locale.
 * @param platform - Command lookup semantics of the host operating system.
 * @returns Native dialog with stable Close/Repair/Remove or Install/Cancel indices.
 */
export function presentCommandManagement(
  state: CommandPresentation, messages: DesktopMessages, platform: NodeJS.Platform,
): MessageBoxOptions {
  const other = state.activeCommand !== undefined && !sameCommand(state.activeCommand, state.destination, platform)
  const detail = [
    format(messages.cliCommandLocation, state.destination),
    ...state.activeCommand === undefined ? [] : [format(messages.cliCommandSelected, state.activeCommand)],
    ...state.target === undefined ? [] : [format(messages.cliCommandTarget, state.target)],
    ...other ? [messages.cliCommandShadowed] : [],
    ...state.selectionUnknown ? [messages.cliCommandSelectionUnknown] : [],
  ].join('\n\n')
  return {
    type: other ? 'warning' : 'info', title: messages.cliCommandTitle,
    message: state.managed ? (state.available ? messages.cliCommandInstalled : messages.cliCommandBroken) : messages.cliCommandNotInstalled,
    detail,
    buttons: state.managed
      ? [messages.cliCommandClose, messages.cliCommandRepair, messages.cliCommandRemove]
      : [messages.cliCommandInstall, messages.cancel],
    defaultId: 0, cancelId: state.managed ? 0 : 1,
  }
}

async function shellCommand(name: DesktopCommandName): Promise<{ activeCommand?: string; selectionUnknown?: boolean }> {
  const shell = userInfo().shell
  if (shell === null) return { selectionUnknown: true }
  const script = `printf '\\0DSH_COMMAND\\0'; command -v ${name}; printf '\\0'`
  const { stdout } = await promisify(execFile)(shell, ['-ilc', script], { timeout: 5000, maxBuffer: 65536 })
  const value = stdout.split('\0DSH_COMMAND\0')[1]?.split('\0')[0]?.trim()
  if (value === undefined) return { selectionUnknown: true }
  if (value === '') return {}
  return isAbsolute(value) && !/[\r\n]/u.test(value) ? { activeCommand: value } : { selectionUnknown: true }
}

/** One visible operation across both commands; updater preparation waits for its started worker to finish. */
export class DesktopCommandManager {
  private operation: Promise<void> | undefined

  /** @param options - Installed resources and shell-owned UI callbacks. */
  constructor(private readonly options: CommandManagerOptions) {}

  /**
   * Open the management dialogs for one command, or join the operation already open for either command.
   * @param name - The command the menu entry names.
   * @returns The open operation.
   */
  show(name: DesktopCommandName): Promise<void> {
    return this.operation ??= this.run(name).finally(() => { this.operation = undefined })
  }

  /** Wait for a command operation already started by the user. */
  async idle(): Promise<void> { await this.operation }

  private async worker(command: DesktopCommand, operation: string, expected?: string, elevated = false): Promise<CommandState> {
    const node = join(this.options.resources, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', process.platform === 'win32' ? 'node.exe' : 'node')
    const entry = join(this.options.resources, 'runtime', 'cli', 'command-manager.js')
    // The worker reads `operation [expected [command launcher]]`; dsh keeps the two-argument form.
    const target = command.name === 'muse' ? ['muse', command.launcher] : []
    const args = [operation, ...expected === undefined && target.length === 0 ? [] : [expected ?? ''], ...target]
    let stdout: string
    try {
      if (elevated) {
        const appleScript = 'on run argv\nset cmd to "/usr/bin/env -i"\nrepeat with arg in argv\nset cmd to cmd & " " & quoted form of (contents of arg)\nend repeat\ndo shell script cmd with administrator privileges\nend run'
        stdout = (await promisify(execFile)('/usr/bin/osascript', ['-e', appleScript, node, entry, ...args],
          { maxBuffer: 65536 })).stdout
      } else {
        const env = Object.fromEntries(Object.entries(process.env)
          .filter(([name]) => !/KEY|SECRET|TOKEN|PASSWORD|^NODE_OPTIONS$|^NODE_PATH$/iu.test(name)))
        stdout = (await promisify(execFile)(node, [entry, ...args],
          { timeout: 30000, maxBuffer: 65536, windowsHide: true, env })).stdout
      }
    } catch (error) {
      if (elevated && object(error) && typeof error.stderr === 'string' && /\(-128\)\s*$/u.test(error.stderr)) {
        throw new CommandWorkerError('ECANCELED', 'Command authorization was cancelled.')
      }
      if (object(error) && typeof error.stdout === 'string' && error.stdout.trim().startsWith('{')) stdout = error.stdout
      else throw new CommandWorkerError('EIO', 'Command-manager process failed.')
    }
    const response: unknown = JSON.parse(stdout.trim())
    if (!object(response) || typeof response.ok !== 'boolean') throw new Error('Invalid command-manager response.')
    if (!response.ok) {
      const code = typeof response.code === 'string' ? response.code : 'EIO'
      if (!elevated && process.platform === 'darwin' && operation !== 'inspect' && ['EACCES', 'EPERM'].includes(code)) {
        return this.worker(command, operation, expected, true)
      }
      throw new CommandWorkerError(code, typeof response.message === 'string' ? response.message : 'Command management failed.')
    }
    return parseState(response.state, process.platform, command.name)
  }

  private async inspect(command: DesktopCommand): Promise<CommandState> {
    const state = await this.worker(command, 'inspect')
    if (process.platform !== 'darwin') return state
    try {
      return { ...state, ...await shellCommand(command.name) }
    } catch {
      // A custom login shell can fail or wait for interaction; its output is not a diagnostic.
      return { ...state, selectionUnknown: true }
    }
  }

  private async run(name: DesktopCommandName): Promise<void> {
    const messages = commandMessages(this.options.messages(), name)
    const museLauncher = this.options.museLauncher
    const command: DesktopCommand | undefined = name === 'dsh' ? { name }
      : museLauncher === undefined ? undefined : { name, launcher: museLauncher }
    if (!this.options.isPackaged || !this.options.isInstalledLocation() || command === undefined) {
      await this.options.show({ type: 'info', title: messages.cliCommandTitle, message: messages.cliCommandInstallApp, buttons: [messages.cliCommandClose] })
      return
    }
    if (this.options.isInstalling()) {
      await this.options.show({ type: 'info', title: messages.cliCommandTitle, message: messages.cliCommandUpdating, buttons: [messages.cliCommandClose] })
      return
    }
    try {
      const state = await this.inspect(command)
      const choice = await this.options.show(presentCommandManagement(state, messages, process.platform))
      if (this.options.isQuitting()) return
      const operation = state.managed ? (choice.response === 1 ? 'install' : choice.response === 2 ? 'remove' : undefined)
        : choice.response === 0 ? 'install' : undefined
      if (operation === undefined) return
      const ownsSelection = state.managed
        && (state.activeCommand === undefined || sameCommand(state.activeCommand, state.destination, process.platform))
      if (operation === 'install' && (state.selectionUnknown || (!ownsSelection && (state.occupied || state.activeCommand !== undefined)))) {
        const confirmation = await this.options.show({
          type: 'warning', title: messages.cliCommandTitle, message: messages.cliCommandSwitch,
          detail: (state.selectionUnknown ? messages.cliCommandSelectionUnknown
            : format(messages.cliCommandSelected, state.activeCommand ?? state.destination))
            + '\n\n' + messages.cliCommandPreserve,
          buttons: [messages.cliCommandContinue, messages.cancel], defaultId: 1, cancelId: 1,
        })
        if (confirmation.response !== 0 || this.options.isQuitting()) return
      }
      const result = await this.worker(command, operation, state.fingerprint)
      if (this.options.isQuitting()) return
      const current = await this.inspect(command)
      const shadowed = current.activeCommand !== undefined && !sameCommand(current.activeCommand, current.destination, process.platform)
      await this.options.show({
        type: shadowed && operation === 'install' ? 'warning' : 'info', title: messages.cliCommandTitle,
        message: operation === 'remove' ? messages.cliCommandRemoved : messages.cliCommandInstalled,
        detail: [operation === 'install' ? messages.cliCommandNewTerminal : state.backup !== undefined && state.managed ? messages.cliCommandPreviousRestored : messages.cliCommandOtherKept,
          ...shadowed && operation === 'install' && current.activeCommand !== undefined
            ? [format(messages.cliCommandSelected, current.activeCommand), messages.cliCommandShadowed] : [],
          ...current.selectionUnknown && operation === 'install' ? [messages.cliCommandSelectionUnknown] : [],
          ...result.preservedBackup === undefined ? [] : [format(messages.cliCommandBackupKept, result.preservedBackup)],
        ].join('\n\n'),
        buttons: [messages.cliCommandClose],
      })
    } catch (error) {
      if (this.options.isQuitting()) return
      const code = error instanceof CommandWorkerError ? error.code : 'EIO'
      if (code === 'ECANCELED') return
      await this.options.show({
        type: 'error', title: messages.cliCommandTitle,
        message: code === 'ESTALE' ? messages.cliCommandChanged : code === 'EOWNERSHIP' ? messages.cliCommandOwnershipError : messages.cliCommandFailed,
        technicalDetails: error instanceof Error ? error.message : '',
        buttons: [messages.cliCommandClose],
      })
    }
  }
}
