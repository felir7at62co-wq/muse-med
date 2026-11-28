/**
 * Probed facts about the machine this preset's commands run on, delivered as runtime context.
 *
 * The same preset runs on a user's own computer and on a shared server, so the persona names no
 * machine. One read-only command through the `shell` service reports the system, the shell that runs
 * the agent's commands and the configured command names; the deployment may add a note. Host aliases
 * from the SSH configuration and mounted volume names are reported only where the deployment turns
 * them on. The host name, login user and home directory are never read, since every fact here reaches
 * the model provider. The probe never opens a connection and never reads a key file.
 */
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Cordis plugin identity. */
export const name = 'muse-machine-context'
/** Scoped system-prompt registry receiving the runtime context. */
export const inject = ['systemPrompt']

/** Runtime-context name shared with the session log's recorded sections. */
export const MACHINE_CONTEXT = 'muse:machine'

/** Deployment choices for the machine description. Invalid values fail plugin load. */
export interface Config {
  /** The deployment's own words about this machine and the computers it may reach. Empty adds nothing. */
  note?: string
  /** Command names whose presence the probe reports, in this order. */
  tools?: string[]
  /**
   * Report the host aliases declared in `~/.ssh/config`. They name the user's other computers, so only a
   * deployment whose agents reach them turns this on.
   */
  sshHosts?: boolean
  /**
   * Report the directories under `/Volumes`, `/mnt` and `/media`. Their names can be personal, so only a
   * deployment whose work lives there turns this on.
   */
  volumes?: boolean
  /** Milliseconds a probe result stays current; the next request after that starts another probe. */
  refreshIntervalMs?: number
  /** Milliseconds the preset mount waits for the first probe before requests proceed without it. */
  firstProbeWaitMs?: number
  /** Milliseconds after which one probe command is killed. */
  probeTimeoutMs?: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  note: z.string().default(''),
  tools: z.array(z.string()).default([]),
  sshHosts: z.boolean().default(false),
  volumes: z.boolean().default(false),
  refreshIntervalMs: z.number().default(600_000),
  firstProbeWaitMs: z.number().default(1500),
  probeTimeoutMs: z.number().default(5000),
})

/** What one probe reported; absent scalar facts are empty strings. */
export interface MachineFacts {
  readonly os: string
  /** Name of the shell that ran the probe, without its directory. */
  readonly shell: string
  /** Host aliases declared in the SSH configuration, without patterns; absent when the probe does not read them. */
  readonly ssh?: readonly string[]
  /** Directories under the usual mount parents; absent when the probe does not list them. */
  readonly volumes?: readonly string[]
  readonly tools: readonly string[]
  readonly missing: readonly string[]
}

/** Which optional facts a probe reads. */
export interface ProbeScope {
  readonly tools: readonly string[]
  readonly sshHosts: boolean
  readonly volumes: boolean
}

/** A command name the probe may pass to `command -v` unquoted. */
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u
/** Longest reported value; a longer one is cut so one odd name cannot fill the context. */
const VALUE_LIMIT = 200
/** Most lines of one repeated fact that are kept. */
const LIST_LIMIT = 20

/**
 * Build the read-only probe. Every fact is one `key<TAB>value` line; a command that is missing or
 * fails leaves its value empty and the other lines intact.
 * @param scope - Validated command names to look up, and whether SSH aliases and volumes are read.
 * @returns POSIX shell text.
 */
export function probeCommand(scope: ProbeScope): string {
  const lines = [
    String.raw`tab=$(printf '\t')
emit() {
  case "$2" in
    *'
'*|*"$tab"*) return ;;
  esac
  printf '%s\t%s\n' "$1" "$2"
}`,
    'emit os "$(uname -sm 2>/dev/null)"',
    'sh_name=$(ps -p $$ -o comm= 2>/dev/null)',
    'sh_name=${sh_name##*/}',
    'emit shell "${sh_name#-}"',
  ]
  if (scope.sshHosts) {
    lines.push(
      'if [ -f "$HOME/.ssh/config" ] && [ -r "$HOME/.ssh/config" ]; then',
      String.raw`  awk 'tolower($0) ~ /^[ \t]*host([ \t]|=)/ {
    sub(/^[ \t]*[^ \t=]+[ \t]*=?[ \t]*/, "")
    for (i = 1; i <= NF; i++) {
      if ($i ~ /^#/) break
      alias = $i
      if (alias ~ /^"[^"]+"$/) alias = substr(alias, 2, length(alias) - 2)
      if (alias ~ /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/ && !seen[alias]++) {
        print "ssh\t" alias
        if (++count >= ${LIST_LIMIT}) exit
      }
    }
  }' "$HOME/.ssh/config"`,
      'fi',
    )
  }
  if (scope.volumes) {
    lines.push(
      'for d in /Volumes/* /mnt/* /media/*; do',
      '  if [ -d "$d" ] && [ ! -L "$d" ]; then emit volume "$d"; fi',
      `done | head -n ${LIST_LIMIT}`,
    )
  }
  if (scope.tools.length > 0) {
    lines.push(
      `for t in ${scope.tools.join(' ')}; do`,
      String.raw`  if command -v "$t" >/dev/null 2>&1; then printf 'tool\t%s\n' "$t"; else printf 'missing\t%s\n' "$t"; fi`,
      'done',
    )
  }
  return lines.join('\n')
}

/**
 * Read the probe's output. Lines without a known key, and SSH or volume lines the scope does not read,
 * are ignored, so shell noise cannot become a fact.
 * @param stdout - Captured standard output of {@link probeCommand}.
 * @param scope - The scope the probe was built with.
 * @returns the facts, or `undefined` when the output names neither a system nor a shell.
 */
export function parseFacts(stdout: string, scope: Omit<ProbeScope, 'tools'>): MachineFacts | undefined {
  const scalar = { os: '', shell: '' }
  const lists = { ssh: [] as string[], volume: [] as string[], tool: [] as string[], missing: [] as string[] }
  for (const line of stdout.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab <= 0) continue
    const key = line.slice(0, tab)
    // Strip terminal control characters from captured values.
    const value = line.slice(tab + 1).replaceAll(/\p{Cc}/gu, '').trim().slice(0, VALUE_LIMIT)
    if (value.length === 0) continue
    if (key === 'os' || key === 'shell') scalar[key] = value
    else if (key === 'ssh' || key === 'volume' || key === 'tool' || key === 'missing') {
      if (lists[key].length < LIST_LIMIT && !lists[key].includes(value)) lists[key].push(value)
    }
  }
  if (scalar.os.length === 0 && scalar.shell.length === 0) return undefined
  return { ...scalar, ...scope.sshHosts ? { ssh: lists.ssh } : {}, ...scope.volumes ? { volumes: lists.volume } : {},
    tools: lists.tool, missing: lists.missing }
}

/**
 * Word the runtime context. The note comes first because it is the deployment's statement of whose
 * machine this is; the probed lines follow.
 * @param note - Deployment note, possibly empty.
 * @param facts - Latest probe result, when one succeeded.
 * @returns the context text, or `''` when there is nothing to say.
 */
export function renderMachineContext(note: string, facts: MachineFacts | undefined): string {
  const lines: string[] = []
  if (note.length > 0) lines.push(note)
  if (facts !== undefined) {
    lines.push(`系统 ${facts.os.length > 0 ? facts.os : '未知'}${facts.shell.length > 0 ? `，shell ${facts.shell}` : ''}。`)
    if (facts.ssh !== undefined) {
      lines.push(facts.ssh.length > 0
        ? `ssh 配置里的主机：${facts.ssh.join('、')}。尚未试连；任务需要且已获授权时，尝试连接对应机器，再按实际结果汇报。`
        : '未探测到 SSH 主机别名。')
    }
    if (facts.volumes !== undefined) lines.push(`/Volumes、/mnt、/media 下的目录：${facts.volumes.length > 0 ? facts.volumes.join('、') : '无'}。`)
    if (facts.tools.length > 0 || facts.missing.length > 0) {
      lines.push(`已装的命令：${facts.tools.length > 0 ? facts.tools.join('、') : '无'}`
        + `${facts.missing.length > 0 ? `；没找到：${facts.missing.join('、')}` : ''}。`)
    }
  }
  if (lines.length === 0) return ''
  return `本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：\n${lines.join('\n')}`
}

function validate(config: Required<Config>): void {
  for (const tool of config.tools) {
    if (!TOOL_NAME.test(tool)) throw new TypeError(`muse-machine-context: tools entry ${JSON.stringify(tool)} is not a plain command name`)
  }
  for (const key of ['refreshIntervalMs', 'firstProbeWaitMs'] as const) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 0) {
      throw new TypeError(`muse-machine-context: ${key} must be a non-negative safe integer, got ${String(config[key])}`)
    }
  }
  if (!Number.isSafeInteger(config.probeTimeoutMs) || config.probeTimeoutMs <= 0) {
    throw new TypeError(`muse-machine-context: probeTimeoutMs must be a positive safe integer, got ${String(config.probeTimeoutMs)}`)
  }
}

/**
 * Register the machine context and keep its facts current for the lifetime of `ctx`.
 *
 * A probe runs when the preset mounts and again on the first request after `refreshIntervalMs`.
 * The context text is whatever the latest finished probe reported; the agent loop records it in
 * the session log and replaces the earlier snapshot when it changes. A missing `shell` service, a
 * rejected command or a failed command keeps the previous facts and never fails a request.
 * @param ctx - Preset scope; disposal cancels a running probe and removes the context.
 * @param input - Deployment note, command names, optional facts and timing.
 * @returns once the first probe finished or `firstProbeWaitMs` elapsed.
 * @throws when a command name or a duration is invalid.
 */
export async function apply(ctx: Context, input: Config = {}): Promise<void> {
  const config: Required<Config> = {
    note: (input.note ?? '').trim(),
    tools: input.tools ?? [],
    sshHosts: input.sshHosts ?? false,
    volumes: input.volumes ?? false,
    refreshIntervalMs: input.refreshIntervalMs ?? 600_000,
    firstProbeWaitMs: input.firstProbeWaitMs ?? 1500,
    probeTimeoutMs: input.probeTimeoutMs ?? 5000,
  }
  validate(config)
  const command = probeCommand(config)
  const disposed = new AbortController()
  let facts: MachineFacts | undefined
  let settledAt: number | undefined
  let running: Promise<void> | undefined

  const probe = (): Promise<void> => {
    running ??= Promise.resolve().then(async () => {
      try {
        if (disposed.signal.aborted) return
        const shell = ctx.get('shell')
        if (shell === undefined) return
        const spec = shell.resolve({ command, timeoutMs: config.probeTimeoutMs, signal: disposed.signal })
        const result = await (await shell.execute(spec)).result()
        if (disposed.signal.aborted || result.exitCode !== 0 || result.timedOut || result.aborted || result.stdout.truncated) return
        const next = parseFacts(result.stdout.text, config)
        if (next !== undefined) facts = next
      } catch (error: unknown) {
        // Machine facts are optional context: a refused or broken probe keeps the previous facts.
        if (!disposed.signal.aborted) ctx.logger.warn(`machine probe failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        settledAt = Date.now()
        running = undefined
      }
    })
    return running
  }

  ctx.effect(() => async () => {
    disposed.abort()
    await running
  }, 'muse-machine-context: probe')
  ctx.effect(() => ctx.systemPrompt.context({
    name: MACHINE_CONTEXT,
    order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY') + 1,
    interpolate: false,
    text: () => {
      if (running === undefined && !disposed.signal.aborted && settledAt !== undefined
        && Date.now() - settledAt >= config.refreshIntervalMs) void probe()
      return renderMachineContext(config.note, facts)
    },
  }), 'muse-machine-context: context')

  const waited = new AbortController()
  try {
    await Promise.race([probe(), delay(config.firstProbeWaitMs, undefined, { signal: waited.signal })])
  } finally {
    waited.abort()
  }
}
