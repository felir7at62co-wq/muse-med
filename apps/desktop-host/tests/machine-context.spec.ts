/** The machine context reports what a probe found plus the deployment's note, and never stops a request. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellRunResult } from '@deepseek-ai/dsh-shell'
import SystemPrompt, { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { configurationFixture } from '../../../packages/settings/settings/tests/configuration-fixture.ts'
import * as MachineContext from '../src/machine-context.ts'

const silentReader = { readFrom: (fromByte: number) => ({ text: '', nextOffset: fromByte, lossy: false }) }

function runResult(stdout: string, overrides: Partial<ShellRunResult> = {}): ShellRunResult {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 5000,
    stdout: { text: stdout, truncated: false },
    stderr: { text: '', truncated: false },
    ...overrides,
  }
}

const CLOUD = 'os\tLinux x86_64\nshell\tbash\nssh\towner-mac\ntool\tssh\nmissing\trsync\n'
const ALL = { sshHosts: true, volumes: true }
const NONE = { sshHosts: false, volumes: false }

/** A scriptable `shell` service recording each probe it ran. */
class FakeShell extends ShellExecutor {
  specs: ShellExecSpec[] = []
  result: ShellRunResult | Promise<ShellRunResult> = runResult(CLOUD)
  runError?: Error
  resolveError?: Error

  override resolve(request: ShellExecRequest): ShellExecSpec {
    if (this.resolveError) throw this.resolveError
    return {
      command: request.command,
      workdir: request.workdir ?? '/work',
      timeoutMs: request.timeoutMs ?? 60_000,
      onExpiry: request.onExpiry ?? 'kill',
      stdoutMaxBytes: request.stdoutMaxBytes ?? 64_000,
      signal: request.signal,
      sandboxPolicy: request.sandboxPolicy,
    }
  }

  override async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    this.specs.push(spec)
    const result = this.result
    const runError = this.runError
    return {
      status: 'completed',
      exitCode: 0,
      signal: null,
      done: Promise.resolve(),
      readOutput: () => ({ delta: '', lossy: false }),
      observed: { stdout: silentReader, stderr: silentReader },
      kill: () => false,
      result: () => runError === undefined ? Promise.resolve(result) : Promise.reject(runError),
    }
  }
}

async function mount(withShell = true) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt, {})
  let shell: FakeShell | undefined
  if (withShell) {
    await ctx.plugin(FakeShell)
    shell = ctx.shell as FakeShell
  }
  const text = async (): Promise<string> => renderContextSnapshot(await ctx.systemPrompt.assemble())
  return { ctx, shell, text }
}

it.skipIf(process.platform === 'win32')('probes the system, the shell, opted-in SSH host aliases and command names with one read-only POSIX command', () => {
  const home = mkdtempSync(join(tmpdir(), 'muse-machine-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  mkdirSync(join(home, '.ssh'))
  writeFileSync(join(home, '.ssh', 'config'), [
    'Host owner-mac  build-box # comment words that are not aliases',
    'Host = equals-form',
    'Host=compact-form',
    'Host "quoted-alias"',
    '  HostName 10.0.0.2',
    '  IdentityFile ~/.ssh/id_ed25519',
    'Host *.internal !bastion',
    'host lower-case',
    'Host *',
    '  ServerAliveInterval 30',
    '',
  ].join('\n'))
  const scope = { tools: ['sh', 'no-such-command-muse'], ...ALL }
  const command = MachineContext.probeCommand(scope)
  const run = (env: NodeJS.ProcessEnv, probe = command): MachineContext.MachineFacts | undefined =>
    MachineContext.parseFacts(execFileSync('sh', ['-c', probe], { env, encoding: 'utf8' }), scope)
  const facts = run({ ...process.env, HOME: home })
  // The system fact is the kernel name and the machine type only; `uname -a` or `-n` would add the host name.
  expect(facts?.os).toMatch(/^(Linux|Darwin) [A-Za-z0-9_]+$/u)
  expect(facts?.shell).toMatch(/^(sh|bash|dash|zsh)$/u)
  // Patterns and negations name no computer; the key path on the IdentityFile line is never reported.
  expect(facts?.ssh).toEqual(['owner-mac', 'build-box', 'equals-form', 'compact-form', 'quoted-alias', 'lower-case'])
  expect(facts?.tools).toEqual(['sh'])
  expect(facts?.missing).toEqual(['no-such-command-muse'])
  // The host name, login user and home directory are never read.
  expect(Object.keys(facts ?? {}).sort()).toEqual(['missing', 'os', 'shell', 'ssh', 'tools', 'volumes'])
  expect(JSON.stringify(facts)).not.toContain(home)
  expect(JSON.stringify(facts)).not.toContain('id_ed25519')
  for (const word of ['hostname', 'id -un', 'emit home']) expect(command).not.toContain(word)
  rmSync(join(home, '.ssh'), { recursive: true })
  expect(run({ ...process.env, HOME: home })?.ssh).toEqual([])
  // Without the deployment's opt-in, neither the SSH configuration nor the mount parents are read.
  const plain = MachineContext.probeCommand({ tools: [], ...NONE })
  for (const word of ['.ssh/config', '/Volumes', 'command -v']) expect(plain).not.toContain(word)
  expect(MachineContext.parseFacts(execFileSync('sh', ['-c', plain], { encoding: 'utf8' }), NONE)).toEqual({
    os: facts?.os, shell: facts?.shell, tools: [], missing: [] })
})

it('keeps only known facts from probe output and bounds them', () => {
  const many = Array.from({ length: 30 }, (_, index) => `ssh\thost-${index}`).join('\n')
  const output = [
    'shell banner without a tab',
    '\tno key',
    'os\tLinux x86_64',
    'shell\tba\u001b[31msh\u0007',
    'host\tcloud-1',
    'user\tmuse',
    `home\t/${'a'.repeat(400)}`,
    `volume\t/mnt/${'v'.repeat(400)}`,
    'unknown\tvalue',
    'ssh\towner-mac',
    'ssh\towner-mac',
    many,
    'volume\t/mnt/data',
  ].join('\n')
  const facts = MachineContext.parseFacts(output, ALL)
  expect(facts).toMatchObject({ os: 'Linux x86_64', shell: 'ba[31msh', tools: [], missing: [] })
  expect(facts).not.toHaveProperty('host')
  expect(facts?.volumes?.[0]).toHaveLength(200)
  expect(facts?.volumes?.[1]).toBe('/mnt/data')
  expect(facts?.ssh).toHaveLength(20)
  expect(facts?.ssh?.slice(0, 2)).toEqual(['owner-mac', 'host-0'])
  // SSH and volume lines the deployment did not opt into are dropped even when the output has them.
  expect(MachineContext.parseFacts(output, NONE)).toEqual({ os: 'Linux x86_64', shell: 'ba[31msh', tools: [], missing: [] })
  expect(MachineContext.parseFacts('user\tmuse\nhome\t/home/muse\nhost\tcloud-1\n', ALL)).toBeUndefined()
  expect(MachineContext.parseFacts('', ALL)).toBeUndefined()
})

it('words the note first, then the probed facts, and says nothing without either', () => {
  expect(MachineContext.renderMachineContext('', undefined)).toBe('')
  expect(MachineContext.renderMachineContext('公司的云上服务器。', undefined))
    .toBe('本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：\n公司的云上服务器。')
  expect(MachineContext.renderMachineContext('公司的云上服务器。', MachineContext.parseFacts(CLOUD, ALL))).toBe([
    '本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：',
    '公司的云上服务器。',
    '系统 Linux x86_64，shell bash。',
    'ssh 配置里的主机：owner-mac。尚未试连；任务需要且已获授权时，尝试连接对应机器，再按实际结果汇报。',
    '/Volumes、/mnt、/media 下的目录：无。',
    '已装的命令：ssh；没找到：rsync。',
  ].join('\n'))
  // A desktop without the opt-ins hears only the system, the shell and the commands.
  expect(MachineContext.renderMachineContext('', MachineContext.parseFacts(CLOUD, NONE))).toBe([
    '本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：',
    '系统 Linux x86_64，shell bash。',
    '已装的命令：ssh；没找到：rsync。',
  ].join('\n'))
  const bare = MachineContext.renderMachineContext('', MachineContext.parseFacts('os\tDarwin arm64\nvolume\t/Volumes/Work\nmissing\tssh\n', ALL))
  expect(bare).toContain('系统 Darwin arm64。')
  expect(bare).toContain('未探测到 SSH 主机别名。')
  expect(bare).toContain('/Volumes、/mnt、/media 下的目录：/Volumes/Work。')
  expect(bare).toContain('已装的命令：无；没找到：ssh。')
  expect(MachineContext.renderMachineContext('', MachineContext.parseFacts('shell\tzsh\n', NONE))).toContain('系统 未知，shell zsh。')
  expect(MachineContext.renderMachineContext('', MachineContext.parseFacts('os\tLinux\n', NONE))).not.toContain('已装的命令')
})

it('delivers the first probe as runtime context and removes it with the plugin', async () => {
  const { ctx, shell, text } = await mount()
  const plugin = await ctx.plugin(MachineContext, { note: ' 公司的云上服务器。 ', tools: ['ssh', 'rsync'], sshHosts: true, refreshIntervalMs: 600_000 })
  expect(shell?.specs).toHaveLength(1)
  expect(shell?.specs[0]).toMatchObject({ timeoutMs: 5000, onExpiry: 'kill' })
  expect(shell?.specs[0]?.command).toContain('for t in ssh rsync; do')
  expect(shell?.specs[0]?.command).toContain('.ssh/config')
  expect(shell?.specs[0]?.command).not.toContain('/Volumes')
  const first = await text()
  expect(first).toContain('公司的云上服务器。\n系统 Linux x86_64，shell bash。')
  expect(first).toContain('ssh 配置里的主机：owner-mac。')
  expect(first).not.toContain('/Volumes')
  // A current result is reused: assembling again starts no probe.
  await text()
  expect(shell?.specs).toHaveLength(1)
  const signal = shell?.specs[0]?.signal
  await plugin.dispose()
  expect(signal?.aborted).toBe(true)
  expect(await text()).not.toContain('本机情况')
})

it('probes again once the result is old and keeps the previous facts when a probe fails', async () => {
  const { ctx, shell, text } = await mount()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  await ctx.plugin(MachineContext, { refreshIntervalMs: 0, sshHosts: true })
  if (shell === undefined) throw new Error('The fake shell is missing')
  shell.result = runResult(CLOUD.replace('owner-mac', 'owner-mac\nssh\tedit-box'))
  // The request that finds the result old still reads it; the next one sees the new probe.
  expect(await text()).not.toContain('edit-box')
  await vi.waitFor(async () => { expect(await text()).toContain('ssh 配置里的主机：owner-mac、edit-box。') })
  const probes = shell.specs.length

  shell.result = runResult('', { exitCode: 127 })
  await text()
  await vi.waitFor(() => { expect(shell.specs.length).toBeGreaterThan(probes) })
  expect(await text()).toContain('owner-mac、edit-box')

  shell.runError = new Error('sandbox refused the command')
  await text()
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('machine probe failed: sandbox refused the command') })
  expect(await text()).toContain('owner-mac、edit-box')

  shell.resolveError = new Error('policy rejected the request')
  await text()
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('machine probe failed: policy rejected the request') })
  expect(await text()).toContain('owner-mac、edit-box')

  delete shell.resolveError
  delete shell.runError
  shell.result = runResult(CLOUD.replace('bash', 'zsh'), { timedOut: true })
  const failedProbes = shell.specs.length
  await text()
  await vi.waitFor(() => { expect(shell.specs.length).toBeGreaterThan(failedProbes) })
  expect(await text()).not.toContain('shell zsh')

  shell.result = runResult(CLOUD.replace('bash', 'zsh'))
  await vi.waitFor(async () => { expect(await text()).toContain('shell zsh') })
})

it('awaits the pending probe after cancelling it during disposal', async () => {
  const { ctx, shell } = await mount()
  if (shell === undefined) throw new Error('The fake shell is missing')
  const result = Promise.withResolvers<ShellRunResult>()
  shell.result = result.promise
  const plugin = await ctx.plugin(MachineContext, { firstProbeWaitMs: 0 })
  let disposed = false
  const closing = plugin.dispose().then(() => { disposed = true })
  try {
    await vi.waitFor(() => { expect(shell.specs[0]?.signal?.aborted).toBe(true) })
    expect(disposed).toBe(false)
  } finally {
    result.resolve(runResult(CLOUD))
    await closing
  }
})

it('lets requests proceed when the first probe is slow or no shell exists', async () => {
  const slow = await mount()
  if (slow.shell === undefined) throw new Error('The fake shell is missing')
  let finish: (result: ShellRunResult) => void = () => {}
  slow.shell.result = new Promise<ShellRunResult>((resolve) => { finish = resolve })
  await slow.ctx.plugin(MachineContext, { note: '主人的 Mac。', firstProbeWaitMs: 5 })
  expect(await slow.text()).toBe('Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n'
    + '本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：\n主人的 Mac。')
  finish(runResult(CLOUD))
  await vi.waitFor(async () => { expect(await slow.text()).toContain('系统 Linux x86_64，shell bash。') })

  const bare = await mount(false)
  await bare.ctx.plugin(MachineContext, { refreshIntervalMs: 0 })
  expect(await bare.text()).toBe('')
  await bare.ctx.plugin(FakeShell)
  await vi.waitFor(async () => { expect(await bare.text()).toContain('系统 Linux x86_64，shell bash。') })
})

it('reads no SSH configuration and lists no mount parents with the default configuration', async () => {
  const { ctx, shell, text } = await mount()
  await ctx.plugin(MachineContext, {})
  const command = shell?.specs[0]?.command ?? ''
  for (const word of ['.ssh/config', '/Volumes', '/mnt', '/media']) expect(command).not.toContain(word)
  // The fake shell still answers with an SSH alias; without the opt-in it is dropped.
  const runtime = await text()
  expect(runtime).toContain('系统 Linux x86_64，shell bash。')
  expect(runtime).not.toContain('owner-mac')
  expect(runtime).not.toContain('ssh 配置')
})

it('refuses command names and durations that cannot be used at plugin load', async () => {
  const { ctx } = await mount()
  await expect(ctx.plugin(MachineContext, { tools: ['ssh', 'rm -rf /'] })).rejects.toThrow('tools entry "rm -rf /" is not a plain command name')
  await expect(ctx.plugin(MachineContext, { tools: ['$(id)'] })).rejects.toThrow('is not a plain command name')
  await expect(ctx.plugin(MachineContext, { refreshIntervalMs: -1 })).rejects.toThrow('refreshIntervalMs must be a non-negative safe integer, got -1')
  await expect(ctx.plugin(MachineContext, { firstProbeWaitMs: 1.5 })).rejects.toThrow('firstProbeWaitMs must be a non-negative safe integer')
  for (const probeTimeoutMs of [-5, 0]) {
    await expect(ctx.plugin(MachineContext, { probeTimeoutMs })).rejects.toThrow('probeTimeoutMs must be a positive safe integer')
  }
})

it('reaches the model as a runtime-context snapshot when an agent preset mounts it', async () => {
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
  ], builtins: { prompt: SystemPrompt, tools: Tools, machine: MachineContext } })
  try {
    await ctx.plugin(Llm); await ctx.plugin(Sessions); await ctx.plugin(SessionProjections)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(LocalFs, { cwd: home })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: home }).await()
    await ctx.plugin(FakeShell)
    await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] }).await()
    await ctx.plugin(AgentPresets, { default: 'lean' })
    const remove = await ctx.agentPresets.register({ id: 'lean', plugins: [
      { name: 'cordis:machine', config: { note: '公司的云上服务器。', tools: ['ssh', 'rsync'], sshHosts: true, volumes: true } },
    ] })
    ctx.effect(() => remove)
    await ctx.loader.await()
    const adapter = new MockAdapter([textResponse('好的。')])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('machine-context'), { provider: 'mock', model: 'mock' }, { cwd: home })
    await ctx.agentPresets.mount(agent.ctx, 'lean')
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '看看我 Mac 上工作间里的文件。' }] }))
    await agent.whenIdle()
    // The request is derived from the session log, so the snapshot the model read is the logged one.
    const snapshots = adapter.requests[0]!.messages.filter(message => message.role === 'user' && message.source?.kind === 'runtime-context')
    expect(snapshots).toHaveLength(1)
    const snapshot = snapshots[0]!.content.map(part => part.type === 'text' ? part.text : '').join('')
    expect(snapshot).toContain([
      '本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：',
      '公司的云上服务器。',
      '系统 Linux x86_64，shell bash。',
      'ssh 配置里的主机：owner-mac。尚未试连；任务需要且已获授权时，尝试连接对应机器，再按实际结果汇报。',
      '/Volumes、/mnt、/media 下的目录：无。',
      '已装的命令：ssh；没找到：rsync。',
    ].join('\n'))
  } finally { await ctx.fiber.dispose() }
})
