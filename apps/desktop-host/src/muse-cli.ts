/** Interactive Muse and one-shot DSH tasks. Console queries retain their original process contract. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import { parseMuseArgs, museUsage } from './muse-arguments.ts'
import { MuseCommandError, withMuseHost, type MuseHost } from './muse-profile.ts'
import { runMuseTerminal, type MuseTerminalTurn } from './muse-terminal.ts'
import { createMuseOutput } from './muse-output.ts'
import { runMuseTurn, museDefaultModel, type MuseTurnAccess } from './muse-session.ts'
import { inspectMuse } from './muse-inspect.ts'
import { replayMuse } from './muse-replay.ts'

const maxInput = 1024 * 1024
function line(value: string): void {
  process.stdout.write(stripVTControlCharacters(value).replaceAll(/[^\P{Cc}\t\n]/gu, '') + '\n')
}
function json(value: object): void {
  process.stdout.write(JSON.stringify(value) + '\n')
}

async function taskText(task: string | undefined): Promise<string> {
  if (task === undefined && !process.stdin.isTTY) {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of process.stdin) {
      if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
        throw new MuseCommandError('MUSE_TASK', '请提供任务内容，或通过管道传入文本。')
      }
      const bytes = Buffer.from(chunk)
      length += bytes.length
      if (length > maxInput) throw new MuseCommandError('MUSE_TASK_SIZE', '任务超过 1 MiB，请引用工作区文件。')
      chunks.push(bytes)
    }
    task = Buffer.concat(chunks).toString('utf8')
  }
  if (!task?.trim() || task.includes('\0')) throw new MuseCommandError('MUSE_TASK', '请提供任务内容，或通过管道传入文本。')
  if (Buffer.byteLength(task) > maxInput) throw new MuseCommandError('MUSE_TASK_SIZE', '任务超过 1 MiB，请引用工作区文件。')
  return task
}

/** Only select from the freshly verified catalog. A saved selection is checked again during resume. */
async function ownerOf(host: MuseHost): Promise<MuseTurnAccess> {
  const current = museDefaultModel(host.ctx)
  if (host.hasAccount) {
    const login = await host.ctx.museAccount.verifyCliLogin()
    const preferred = current.provider.startsWith('muse-cloud-') ? current.provider : 'muse-cloud-' + current.provider
    const route = login.routes.find(item => item.provider === preferred && item.model === current.model)
      ?? login.routes.find(item => item.provider === preferred) ?? login.routes[0]
    if (!route) throw new MuseCommandError('MUSE_ACCOUNT', '账号没有可用模型。请核对模型权限。')
    return { ...login, defaultModel: route }
  }
  // A local-only CLI cannot silently change to an account mid-conversation, or use an implicit default provider.
  const models = host.configuration.models
  if (!models?.length) throw new MuseCommandError('MUSE_LOGIN', '请先在 Muse 的个人空间登录，或配置独立的 CLI 模型。')
  return {
    accountKey: 'local-profile',
    defaultModel: current,
    allowsModel: (provider, model) => models.some(row => row.provider === provider && row.model === model),
    isCurrent: () => Promise.resolve(!existsSync(host.sessionFile)),
  }
}

function submit(host: MuseHost, request: MuseTerminalTurn): Promise<number> {
  return runMuseTurn(host.ctx, { ...request, owner: () => ownerOf(host), cwd: host.cwd, preset: host.preset })
}

/**
 * Dispatch arguments supplied by the installed DSH launcher without interpreting a query as Agent work.
 * @param args - Inner arguments, including the original console command where applicable.
 * @param support - Desktop support directory used for bundled workspace tools.
 * @returns Exit code for the enclosing dsh process.
 */
export async function runMuseCommand(args: readonly string[], support: string): Promise<number> {
  const invocation = parseMuseArgs(args, process.env, process.cwd())
  if (invocation.kind === 'queries') {
    const { runMuseCli } = await import('@deepseek-ai/dsh-muse-account')
    const nested = process.env.DSH_MUSE_SOCKET !== undefined || process.env.DSH_MUSE_TURN !== undefined
      || process.env.DSH_SESSION_ID !== undefined || process.env.MUSE_CLI_TURN_ONLY !== undefined
    const env = nested && !process.env.DSH_MUSE_TURN && !process.env.DSH_SESSION_ID && !process.env.MUSE_CLI_TURN_ONLY
      ? { ...process.env, MUSE_CLI_TURN_ONLY: '1' } : process.env
    return runMuseCli({
      argv: invocation.args, env, home: homedir(), stdout: process.stdout, stderr: process.stderr, now: () => new Date(),
    })
  }
  if (invocation.kind === 'help') {
    if (invocation.json) json({ ok: true, help: museUsage })
    else line(museUsage)
    return 0
  }
  // Do not announce success until both the Session and the Host have finished closing.
  const output = invocation.kind === 'run' || invocation.kind === 'invalid'
    ? createMuseOutput(invocation.jsonl ? 'jsonl' : invocation.json ? 'json' : 'text', process.stdout, process.stderr) : undefined
  const fail = (code: string, message: string, status: number): number => {
    if (output) return output.fail(code, message, status)
    if ('json' in invocation && invocation.json) json({ ok: false, error: { code, message } })
    else process.stderr.write(message + '\n')
    return status
  }
  if (invocation.kind === 'invalid') return fail('MUSE_USAGE', invocation.message, 2)
  if (invocation.kind === 'interactive' && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    return fail('MUSE_TTY', '交互模式需要终端。脚本请用 muse run "任务" --json。', 2)
  }
  const controller = new AbortController()
  const { signal } = controller
  let reading = invocation.kind === 'run' && invocation.task === undefined && !process.stdin.isTTY
  const cancel = (): void => {
    controller.abort()
    if (reading) process.stdin.destroy()
  }
  const cancelled = (): number => fail('MUSE_CLI_CANCELLED', '本轮已停止。请核对会话和已有文件。', 130)
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  try {
    const input = invocation.kind === 'run' ? await taskText(invocation.task) : undefined
    reading = false
    let report: { ok: boolean; data: object; lines: readonly string[] } | undefined
    const status = await withMuseHost(invocation, support, signal, async (host) => {
      if (invocation.kind === 'interactive') {
        return runMuseTerminal({ ...invocation, cwd: host.cwd, signal, turn: request => submit(host, request) })
      }
      if (invocation.kind === 'run') {
        if (input === undefined || !output) throw new MuseCommandError('MUSE_TASK', '请提供任务内容。')
        return submit(host, {
          ...invocation, task: input, signal,
          onEvent: output.onEvent.bind(output), onDiagnostic: output.onDiagnostic.bind(output),
        })
      }
      const { ctx, cwd, preset } = host
      report = invocation.kind === 'replay'
        ? await replayMuse(ctx, { cwd, preset, signal })
        : await inspectMuse(ctx, { cwd, preset, kind: invocation.kind, sessionFile: host.sessionFile,
          primaryAvailable: host.primaryAvailable, localSkillSourcesOnly: true, ...host.configuration })
      return report.ok ? 0 : 1
    })
    if (signal.aborted) return cancelled()
    if (output) return output.finish(status)
    if (report) {
      if ('json' in invocation && invocation.json) json({ ...report.data, ok: report.ok })
      else line(report.lines.join('\n'))
    }
    return status
  } catch (error) {
    if (signal.aborted) return cancelled()
    if (error instanceof MuseCommandError) return fail(error.code, error.message, error.code.startsWith('MUSE_TASK') ? 2 : 1)
    return fail('MUSE_HOST', 'Muse 运行环境未就绪，请核对桌面运行包和本地配置。没有自动重试。', 1)
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}
