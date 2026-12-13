import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { unsupportedModel, unsupportedInbox, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import SandboxProvider from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TerminalSessionService, { TerminalSessionId } from '@deepseek-ai/dsh-terminal'
import type { TerminalSendResult, TerminalWaitReason } from '@deepseek-ai/dsh-terminal'
import type { SubprocessOutcome, SubprocessTerminalHandle, SubprocessTerminalSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { ENCODING_PREAMBLE } from '@deepseek-ai/dsh-pwsh-local'
import { BashTerminalBackend, PWSH_PROMPT_SETUP } from '@deepseek-ai/dsh-terminal-bash'
import { DEFAULT_PWSH_ARGS, resolveConfig } from '@deepseek-ai/dsh-terminal-bash/src/config.ts'
import type { ShellDialect } from '@deepseek-ai/dsh-terminal-bash/src/config.ts'
import { LocalPtySession } from '@deepseek-ai/dsh-terminal-bash/src/session.ts'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const release of cleanup.splice(0)) await release()
})

class RecordingSandbox extends SandboxProvider {
  calls: { argv: readonly string[]; policy: SandboxPolicy }[] = []

  async confine(argv: readonly string[], policy: SandboxPolicy): Promise<ConfinedArgv> {
    this.calls.push({ argv, policy })
    return { argv: ['/t01-confined', ...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

function result(waitReason: TerminalWaitReason = 'stdin_read'): TerminalSendResult {
  return { viewport: 'dsh> ', waitReason, sessionStatus: { kind: 'running' }, truncated: false }
}

async function fixture(
  shellArgs?: string[],
  shellDialect: ShellDialect = 'pwsh',
  mode: 'danger-full-access' | 'workspace-write' = 'danger-full-access',
) {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(TerminalSessionService)
  await ctx.plugin(RecordingSandbox)
  await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: '/t01-fixture' })
  const id = SessionId('t01-startup-argv')
  const owner: Agent = {
    id, options: {}, session: Session.create(id), model: unsupportedModel(), inbox: unsupportedInbox(),
    status: 'idle', ctx,
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel: () => {},
    runMaintenance: task => task(new AbortController().signal), whenIdle: () => Promise.resolve(),
  }
  const config = resolveConfig({
    backendType: 'shell', shellDialect, shellPath: shellDialect === 'pwsh' ? 'pwsh' : '/bin/bash',
    ...shellArgs === undefined ? {} : { shellArgs },
    rows: 40, cols: 160, scrollbackLines: 100, scrollbackMaxBytes: 32_768, maxReadBytes: 16_384,
    pollIntervalMs: 10, exactProbeAfterMs: 20, idleSilenceMs: 300, handoffGraceMs: 300,
    promptTailGraceMs: 0, timeoutMs: 8_000, disposeGraceMs: 500,
  })
  const output = new PassThrough()
  const done = Promise.withResolvers<SubprocessOutcome>()
  const handle: SubprocessTerminalHandle = {
    pid: 123, output, done: done.promise,
    write: async () => {}, resize: async () => {},
    inspectActivity: async () => ({ state: 'unknown', revision: 0 }),
    inspectForeground: async () => ({ processGroupId: 123, inputWaiting: false }),
    signalForeground: async () => 123,
    terminate: async () => { output.end(); done.resolve({ exitCode: 0, signal: null }) },
  }
  const session = new LocalPtySession(handle, config)
  cleanup.push(() => session.close('test finished'))
  const send = vi.spyOn(session, 'startSend').mockImplementation(() => ({
    done: Promise.resolve(result()), readOutput: () => ({ delta: '', truncated: false }), cancel: () => false,
  }))
  const spawn = vi.fn<(spec: SubprocessTerminalSpawnSpec) => Promise<SubprocessTerminalHandle>>()
    .mockResolvedValue(handle)
  const backend = new BashTerminalBackend(ctx, config, spawn, () => session)
  const spec = { owner, sessionId: TerminalSessionId('t01-pty'), type: 'shell', cwd: '/t01-fixture' }
  return { ctx, config, backend, spec, session, send, spawn }
}

describe('PowerShell startup argv', () => {
  it.each([
    { label: 'absent', args: undefined },
    { label: 'empty', args: [] },
    { label: 'explicit defaults', args: [...DEFAULT_PWSH_ARGS] },
  ])('installs fixed initialization once before interactive input for $label arguments', async ({ args }) => {
    const { backend, spec, send, spawn, session } = await fixture(args)
    expect(await backend.spawn(spec)).toBe(session)
    const argv = spawn.mock.calls[0]![0].argv
    expect(argv.slice(0, -1)).toEqual(['pwsh', ...DEFAULT_PWSH_ARGS, '-NoExit', '-EncodedCommand'])
    expect(Buffer.from(argv.at(-1)!, 'base64').toString('utf16le')).toBe(ENCODING_PREAMBLE + PWSH_PROMPT_SETUP)
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]![0]).toEqual({ text: '', submit: false })
    expect(session.motd).toBe('dsh> ')
  })

  it.each([
    ['-NoProfile'],
    ['-NoExit', '-Command', "Write-Output 't01-fixed'"],
    ['-NoExit', '-File', 't01-self-authored.ps1'],
  ])('preserves explicit argv %j and its existing stdin initialization', async (...args) => {
    const { backend, spec, send, spawn } = await fixture(args)
    await backend.spawn(spec)
    expect(spawn.mock.calls[0]![0].argv).toEqual(['pwsh', ...args])
    expect(send.mock.calls[0]![0]).toEqual({ text: ENCODING_PREAMBLE + PWSH_PROMPT_SETUP, submit: true })
  })

  it('passes the fixed bootstrap through the existing sandbox before allocation', async () => {
    const { ctx, backend, spec, spawn } = await fixture(undefined, 'pwsh', 'workspace-write')
    await backend.spawn(spec)
    const sandbox = ctx.sandbox as RecordingSandbox
    expect(sandbox.calls).toHaveLength(1)
    expect(sandbox.calls[0]!.policy.mode).toBe('workspace-write')
    expect(spawn.mock.calls[0]![0].argv).toEqual(['/t01-confined', ...sandbox.calls[0]!.argv])
    expect(sandbox.calls[0]!.argv.slice(0, -1)).toEqual(['pwsh', ...DEFAULT_PWSH_ARGS, '-NoExit', '-EncodedCommand'])
  })

  it('keeps startup unpublished across silence without submitting another initialization', async () => {
    const { backend, spec, send } = await fixture()
    const first = Promise.withResolvers<TerminalSendResult>()
    const second = Promise.withResolvers<TerminalSendResult>()
    const firstStarted = Promise.withResolvers<undefined>()
    const secondStarted = Promise.withResolvers<undefined>()
    send.mockImplementationOnce(() => {
      firstStarted.resolve(undefined)
      return { done: first.promise, readOutput: () => ({ delta: '', truncated: false }), cancel: () => false }
    }).mockImplementationOnce(() => {
      secondStarted.resolve(undefined)
      return { done: second.promise, readOutput: () => ({ delta: '', truncated: false }), cancel: () => false }
    })
    const spawning = backend.spawn(spec)
    let published = false
    void spawning.then(() => { published = true })
    await firstStarted.promise
    first.resolve(result('inferred_idle'))
    await secondStarted.promise
    expect(published).toBe(false)
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { text: '', submit: false }, { text: '', submit: false },
    ])
    second.resolve(result())
    await spawning
  })

  it.each([
    { reason: 'session_exit' as const, code: 'STARTUP_EXITED' },
    { reason: 'timeout' as const, code: 'STARTUP_TIMEOUT' },
  ])('awaits unpublished resource cleanup after $reason', async ({ reason, code }) => {
    const { backend, spec, session, send } = await fixture()
    send.mockReturnValue({ done: Promise.resolve(result(reason)), readOutput: () => ({ delta: '', truncated: false }), cancel: () => false })
    const closeStarted = Promise.withResolvers<undefined>()
    const closeRelease = Promise.withResolvers<undefined>()
    const originalClose = session.close.bind(session)
    vi.spyOn(session, 'close').mockImplementation(async (why) => {
      closeStarted.resolve(undefined)
      await closeRelease.promise
      await originalClose(why)
    })
    let rejected = false
    const spawning = backend.spawn(spec)
    const checked = expect(spawning).rejects.toMatchObject({ code })
    void spawning.catch(() => { rejected = true })
    await closeStarted.promise
    expect(rejected).toBe(false)
    closeRelease.resolve(undefined)
    await checked
  })

  it('does not allocate after an already cancelled request', async () => {
    const { backend, spec, spawn } = await fixture()
    const controller = new AbortController()
    const reason = new Error('t01-before-allocation')
    controller.abort(reason)
    await expect(backend.spawn({ ...spec, signal: controller.signal })).rejects.toBe(reason)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('preserves the caller abort and closes while awaiting the first controlled prompt', async () => {
    const { backend, spec, send, session } = await fixture()
    const started = Promise.withResolvers<undefined>()
    send.mockImplementation(() => {
      started.resolve(undefined)
      return { done: new Promise<TerminalSendResult>(() => {}), readOutput: () => ({ delta: '', truncated: false }), cancel: () => false }
    })
    const close = vi.spyOn(session, 'close')
    const controller = new AbortController()
    const reason = new Error('t01-during-startup')
    const spawning = backend.spawn({ ...spec, signal: controller.signal })
    const checked = expect(spawning).rejects.toBe(reason)
    await started.promise
    expect(send.mock.calls[0]![0].signal).toBe(controller.signal)
    controller.abort(reason)
    await checked
    expect(close).toHaveBeenCalledWith('PTY startup failed')
  })

  it('retains one absolute deadline when no controlled prompt arrives', async () => {
    const { backend, spec, send, session } = await fixture()
    const started = Promise.withResolvers<undefined>()
    const cancel = vi.fn(() => false)
    send.mockImplementation(() => {
      started.resolve(undefined)
      return { done: new Promise<TerminalSendResult>(() => {}), readOutput: () => ({ delta: '', truncated: false }), cancel }
    })
    const close = vi.spyOn(session, 'close')
    vi.useFakeTimers()
    const spawning = backend.spawn(spec)
    const checked = expect(spawning).rejects.toMatchObject({ code: 'STARTUP_TIMEOUT' })
    await started.promise
    await vi.advanceTimersByTimeAsync(8_000)
    await checked
    expect(cancel).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledWith('PTY startup failed')
  })

  it('keeps Bash argv, prompt environment and initialization unchanged', async () => {
    const { backend, spec, send, spawn, session } = await fixture(undefined, 'bash')
    const initialize = vi.spyOn(session, 'initialize').mockResolvedValue(undefined)
    await backend.spawn(spec)
    expect(spawn.mock.calls[0]![0].argv).toEqual(['/bin/bash', '--noprofile', '--norc', '-i'])
    expect(spawn.mock.calls[0]![0].env).toMatchObject({ PS1: 'dsh> ' })
    expect(initialize).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
  })
})
