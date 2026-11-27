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

const CLOUD = 'os\tLinux x86_64\nhost\tcloud-1\nuser\tmuse\nhome\t/home/muse\nssh\towner-mac\ntool\tssh\nmissing\trsync\n'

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

it.skipIf(process.platform === 'win32')('probes the system, SSH host aliases and command names with one read-only POSIX command', () => {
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
  const command = MachineContext.probeCommand(['sh', 'no-such-command-muse'])
  const run = (env: NodeJS.ProcessEnv): MachineContext.MachineFacts | undefined =>
    MachineContext.parseFacts(execFileSync('sh', ['-c', command], { env, encoding: 'utf8' }))
  const facts = run({ ...process.env, HOME: home })
  expect(facts?.os).toMatch(/^(Linux|Darwin) /u)
  expect(facts?.user.length).toBeGreaterThan(0)
  expect(facts?.home).toBe(home)
  // Patterns and negations name no computer; the key path on the IdentityFile line is never reported.
  expect(facts?.ssh).toEqual(['owner-mac', 'build-box', 'equals-form', 'compact-form', 'quoted-alias', 'lower-case'])
  expect(facts?.tools).toEqual(['sh'])
  expect(facts?.missing).toEqual(['no-such-command-muse'])
  expect(JSON.stringify(facts)).not.toContain('id_ed25519')
  rmSync(join(home, '.ssh'), { recursive: true })
  expect(run({ ...process.env, HOME: home })?.ssh).toEqual([])
  const multilineHome = home + '\nhost\twrong-host'
  expect(run({ ...process.env, HOME: multilineHome })).toMatchObject({ host: facts?.host, home: '' })
  expect(MachineContext.probeCommand([])).not.toContain('command -v')
})

it('keeps only known facts from probe output and bounds them', () => {
  const many = Array.from({ length: 30 }, (_, index) => `ssh\thost-${index}`).join('\n')
  const facts = MachineContext.parseFacts([
    'shell banner without a tab',
    '\tno key',
    'os\tLinux x86_64',
    'host\tcloud\u001b[31m-1\u0007',
    'user\t',
    `home\t/${'a'.repeat(400)}`,
    'unknown\tvalue',
    'ssh\towner-mac',
    'ssh\towner-mac',
    many,
    'volume\t/mnt/data',
  ].join('\n'))
  expect(facts).toMatchObject({ os: 'Linux x86_64', host: 'cloud[31m-1', user: '', volumes: ['/mnt/data'], tools: [], missing: [] })
  expect(facts?.home).toHaveLength(200)
  expect(facts?.ssh).toHaveLength(20)
  expect(facts?.ssh.slice(0, 2)).toEqual(['owner-mac', 'host-0'])
  expect(MachineContext.parseFacts('user\tmuse\nhome\t/home/muse\n')).toBeUndefined()
  expect(MachineContext.parseFacts('')).toBeUndefined()
})

it('words the note first, then the probed facts, and says nothing without either', () => {
  const facts = MachineContext.parseFacts(CLOUD)
  expect(MachineContext.renderMachineContext('', undefined)).toBe('')
  expect(MachineContext.renderMachineContext('公司的云上服务器。', undefined))
    .toBe('本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：\n公司的云上服务器。')
  expect(MachineContext.renderMachineContext('公司的云上服务器。', facts)).toBe([
    '本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：',
    '公司的云上服务器。',
    '系统 Linux x86_64，主机名 cloud-1，登录用户 muse，主目录 /home/muse。',
    'ssh 配置里的主机：owner-mac。尚未试连；任务需要且已获授权时，尝试连接对应机器，再按实际结果汇报。',
    '/Volumes、/mnt、/media 下的目录：无。',
    '已装的命令：ssh；没找到：rsync。',
  ].join('\n'))
  const bare = MachineContext.renderMachineContext('', MachineContext.parseFacts('os\tDarwin arm64\nvolume\t/Volumes/Work\nmissing\tssh\n'))
  expect(bare).toContain('系统 Darwin arm64，主机名 未知，登录用户 未知，主目录 未知。')
  expect(bare).toContain('未探测到 SSH 主机别名。')
  expect(bare).toContain('/Volumes、/mnt、/media 下的目录：/Volumes/Work。')
  expect(bare).toContain('已装的命令：无；没找到：ssh。')
  expect(MachineContext.renderMachineContext('', MachineContext.parseFacts('os\tLinux\n'))).not.toContain('已装的命令')
})

it('delivers the first probe as runtime context and removes it with the plugin', async () => {
  const { ctx, shell, text } = await mount()
  const plugin = await ctx.plugin(MachineContext, { note: ' 公司的云上服务器。 ', tools: ['ssh', 'rsync'], refreshIntervalMs: 600_000 })
  expect(shell?.specs).toHaveLength(1)
  expect(shell?.specs[0]).toMatchObject({ timeoutMs: 5000, onExpiry: 'kill' })
  expect(shell?.specs[0]?.command).toContain('for t in ssh rsync; do')
  const first = await text()
  expect(first).toContain('公司的云上服务器。\n系统 Linux x86_64，主机名 cloud-1')
  expect(first).toContain('ssh 配置里的主机：owner-mac。')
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
  await ctx.plugin(MachineContext, { refreshIntervalMs: 0 })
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
  shell.result = runResult(CLOUD.replace('cloud-1', 'replacement-host'), { timedOut: true })
  const failedProbes = shell.specs.length
  await text()
  await vi.waitFor(() => { expect(shell.specs.length).toBeGreaterThan(failedProbes) })
  expect(await text()).not.toContain('replacement-host')

  shell.result = runResult(CLOUD.replace('cloud-1', 'replacement-host'))
  await vi.waitFor(async () => { expect(await text()).toContain('replacement-host') })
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
  await vi.waitFor(async () => { expect(await slow.text()).toContain('主机名 cloud-1') })

  const bare = await mount(false)
  await bare.ctx.plugin(MachineContext, { refreshIntervalMs: 0 })
  expect(await bare.text()).toBe('')
  await bare.ctx.plugin(FakeShell)
  await vi.waitFor(async () => { expect(await bare.text()).toContain('主机名 cloud-1') })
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
      { name: 'cordis:machine', config: { note: '公司的云上服务器。', tools: ['ssh', 'rsync'] } },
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
      '系统 Linux x86_64，主机名 cloud-1，登录用户 muse，主目录 /home/muse。',
      'ssh 配置里的主机：owner-mac。尚未试连；任务需要且已获授权时，尝试连接对应机器，再按实际结果汇报。',
      '/Volumes、/mnt、/media 下的目录：无。',
      '已装的命令：ssh；没找到：rsync。',
    ].join('\n'))
  } finally { await ctx.fiber.dispose() }
})
