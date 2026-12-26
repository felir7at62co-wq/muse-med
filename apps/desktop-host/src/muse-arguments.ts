/** The desktop-owned command surface. Query commands keep their own parser and login-file semantics. */
import { parseArgs } from 'node:util'

/** Displayed without booting the host or accessing a login. */
export const museUsage = `Muse · 终端助手

  muse [--cwd 目录] [--model 模型]           开始对话，输入 /help 查看会话命令
  muse resume 会话ID                         继续同一账号、同一工作区的会话
  muse run "任务" [--session 会话ID]          单次运行，也可从管道或 - 读取任务
  muse -p "任务" --json                     同 run，兼容 --session-id 和 --output-format
  muse doctor                                检查本机运行能力和缺项
  muse skills list | tools list              查看技能或工具
  muse models list | mcp list                查看本地模型或 MCP 配置
  muse test replay                           离线验证会话、工具与文件
  muse rank | script | tasks | usage         沿用原有查询命令
  muse help queries                          查看全部查询命令

run 支持 --cwd、--model、--json 和 --jsonl。--json 输出一个结果，--jsonl 逐行输出事件。
--output-format 可选 text、json、stream-json。诊断和清单支持 --json。实际对话使用所选模型，可能产生费用。工具需要批准时本轮会停止。
`

type Selection = { cwd: string; sessionId?: string | undefined; model?: string | undefined }
type Inspection = 'doctor' | 'skills' | 'tools' | 'models' | 'mcp'
const commands = new Set(['run', 'resume', 'doctor', 'tools', 'skills', 'models', 'mcp', 'test'])
const helpFlags = new Set(['help', '-h', '--help'])

/** Fully validated command before any workspace, profile or account is accessed. */
export type MuseInvocation =
  | { kind: 'queries'; args: readonly string[] }
  | { kind: 'help'; json: boolean }
  | { kind: 'invalid'; json: boolean; jsonl: boolean; message: string }
  | ({ kind: 'interactive' } & Selection)
  | ({ kind: 'run'; task: string | undefined; json: boolean; jsonl: boolean } & Selection)
  | { kind: Inspection | 'replay'; cwd: string; json: boolean }

/**
 * Resolve the command before reading sign-in state. Inside an agent shell the console's turn-scoped policy always owns it.
 * @param args - Arguments following the Muse launcher.
 * @param env - Process markers supplied by the parent.
 * @param workspace - Default working directory.
 * @returns An invocation, a forwarded query or a safe usage diagnostic.
 */
export function parseMuseArgs(args: readonly string[], env: NodeJS.ProcessEnv, workspace: string): MuseInvocation {
  if ([env.DSH_SESSION_ID, env.DSH_MUSE_TURN, env.DSH_MUSE_SOCKET, env.MUSE_CLI_TURN_ONLY].some(value => value !== undefined)) {
    return { kind: 'queries', args }
  }
  const head = args[0] === '-p' || args[0] === '--print' ? 'run' : args[0]
  if (head === 'help' && args[1] === 'queries') return { kind: 'queries', args: ['--help', ...args.slice(2)] }
  if (head && helpFlags.has(head)) {
    // The console owns its topic names and translated aliases, including flags before the topic.
    const topic = args.slice(1).find(token => !token.startsWith('-'))
    if (topic && !commands.has(topic)) return { kind: 'queries', args }
  }
  const optionsOnly = head === undefined || /^--(?:cwd|model)(?:=|$)/u.test(head)
  if (!optionsOnly && !commands.has(head) && !helpFlags.has(head)) {
    return { kind: 'queries', args }
  }
  const flagsOnly = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length)
  const asks = (format: string): boolean => flagsOnly.some((token, i) => token === `--output-format=${format}`
    || (token === '--output-format' && flagsOnly[i + 1] === format))
  const invalid = (message: string): MuseInvocation => ({
    kind: 'invalid', json: flagsOnly.includes('--json') || asks('json'),
    jsonl: flagsOnly.includes('--jsonl') || asks('stream-json'), message,
  })
  try {
    const parsed = parseArgs({
      args: optionsOnly ? [...args] : args.slice(1), allowPositionals: true, strict: true, tokens: true,
      options: {
        help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' }, jsonl: { type: 'boolean' },
        model: { type: 'string' }, cwd: { type: 'string' }, session: { type: 'string' },
        'session-id': { type: 'string' }, 'output-format': { type: 'string' },
      },
    })
    const { values, positionals } = parsed
    const output = values['output-format']
    const sessionId = values.session ?? values['session-id']
    const json = values.json === true || output === 'json'
    const jsonl = values.jsonl === true || output === 'stream-json'
    if (output !== undefined && (!['json', 'text', 'stream-json'].includes(output) || values.json || values.jsonl)) {
      return invalid('请只指定一种输出格式，可选 text、json、stream-json。')
    }
    if (values.session !== undefined && values['session-id'] !== undefined) return invalid('请只指定一个会话。')
    const flags = parsed.tokens.filter(token => token.kind === 'option').map(token => token.name)
    if (new Set(flags).size !== flags.length || (json && jsonl)) return invalid('请勿重复选项，--json 和 --jsonl 只能选一个。')
    if (values.help || head === '--help' || head === '-h' || head === 'help') return { kind: 'help', json: json || jsonl }
    if ([values.model, values.cwd, sessionId].some(value => value !== undefined && (!value.trim() || /\p{Cc}/u.test(value)))) {
      return invalid('工作区、模型和会话 ID 不能为空或含控制字符。')
    }
    const cwd = values.cwd ?? workspace
    if (head === 'run') {
      if (positionals.length > 1) return invalid('请把整段任务放在一对引号内，或通过标准输入传入。')
      const task = positionals[0] === '-' ? undefined : positionals[0]
      return { kind: 'run', task, cwd, sessionId, model: values.model, json, jsonl }
    }
    if (sessionId !== undefined || jsonl || output !== undefined) return invalid('会话参数和输出格式仅用于 muse run。')
    if (optionsOnly || head === 'resume') {
      const sessionId = positionals[0]
      if (json || positionals.length !== (optionsOnly ? 0 : 1) || (!optionsOnly && (!sessionId?.trim() || /\p{Cc}/u.test(sessionId)))) {
        return invalid('继续对话请用 muse resume 会话ID。需要 JSON 时请用 muse run --session 会话ID --json。')
      }
      return { kind: 'interactive', sessionId, model: values.model, cwd }
    }
    if (values.model !== undefined) return invalid('--model 只用于对话或单次任务。')
    if (head === 'doctor' && positionals.length === 0) return { kind: head, cwd, json }
    if (head === 'test' && !values.cwd && positionals.length === 1 && positionals[0] === 'replay') return { kind: 'replay', cwd, json }
    if ((head === 'skills' || head === 'models' || head === 'tools' || head === 'mcp')
      && positionals.length === 1 && positionals[0] === 'list') return { kind: head, cwd, json }
  } catch {
    return invalid('选项不正确或缺少参数。请用 muse --help 查看用法。')
  }
  return invalid('命令参数不正确。请用 muse --help 查看用法。')
}
