/**
 * Probed facts about the machine this preset's commands run on, delivered as runtime context.
 *
 * The same preset runs on a user's own computer and on a shared server, so the persona names no
 * machine. One read-only command through the `shell` service reports the system, the shell that runs
 * the agent's commands and the configured command names; the deployment may add a note. Host aliases
 * from the SSH configuration and mounted volume names are reported only where the deployment turns
 * them on. The host name, login user and home directory are never read, since every fact here reaches
 * the model provider. The probe never opens a connection and never reads a key file.
 *
 * The agent loop appends a new runtime-context snapshot when this text changes and keeps the earlier ones
 * in the history it sends. Before each step, any earlier snapshot whose machine description holds facts
 * the current configuration does not report, such as the host name, login user and home directory of an
 * older probe, is replaced in place by the same snapshot with the current description.
 */
import { setTimeout as delay } from 'node:timers/promises'
import { z as zod } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { freezeMessage } from '@deepseek-ai/dsh-llm'
import type { ContextSnapshotSection, MessageSource, UserMessage } from '@deepseek-ai/dsh-llm'
import { isReplacementSurfaceEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
// Type-only: the `compaction/prune` shadow-price event.
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-token-meter'

/** Cordis plugin identity. */
export const name = 'muse-machine-context'
/** Scoped system-prompt registry, the snapshot projection registry and the token meter pricing replaced snapshots. */
export const inject = ['systemPrompt', 'sessionProjections', 'tokenMeter']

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
    // A sandbox that refuses the setuid `ps` still names the shell that `-c` started.
    'if [ -z "$sh_name" ]; then sh_name=$0; fi',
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

/** First line of every machine description, including the descriptions of the probe that read the host name. */
const HEADER = '本机情况（你的命令在这台机器上执行；由 Muse 自动查得，有变化会更新）：'
/** Value printed for a system the probe did not name. */
const UNKNOWN = '未知'
const SSH_PREFIX = 'ssh 配置里的主机：'
const SSH_SUFFIX = '。尚未试连；任务需要且已获授权时，尝试连接对应机器，再按实际结果汇报。'
const SSH_NONE = '未探测到 SSH 主机别名。'
const VOLUMES_PREFIX = '/Volumes、/mnt、/media 下的目录：'
const TOOLS_PREFIX = '已装的命令：'
const MISSING_SEPARATOR = '；没找到：'
/** The probe's system line: the kernel name and machine type only, then the shell name when known. */
const SYSTEM_LINE = /^系统 ([^\s，。、；]+ [^\s，。、；]+|未知)(?:，shell ([^\s，。、；]+))?。$/u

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
    lines.push(`系统 ${facts.os.length > 0 ? facts.os : UNKNOWN}${facts.shell.length > 0 ? `，shell ${facts.shell}` : ''}。`)
    if (facts.ssh !== undefined) lines.push(facts.ssh.length > 0 ? `${SSH_PREFIX}${facts.ssh.join('、')}${SSH_SUFFIX}` : SSH_NONE)
    if (facts.volumes !== undefined) lines.push(`${VOLUMES_PREFIX}${facts.volumes.length > 0 ? facts.volumes.join('、') : '无'}。`)
    if (facts.tools.length > 0 || facts.missing.length > 0) {
      lines.push(`${TOOLS_PREFIX}${facts.tools.length > 0 ? facts.tools.join('、') : '无'}`
        + `${facts.missing.length > 0 ? `${MISSING_SEPARATOR}${facts.missing.join('、')}` : ''}。`)
    }
  }
  if (lines.length === 0) return ''
  return `${HEADER}\n${lines.join('\n')}`
}

/**
 * Whether a recorded machine description reports only what the current configuration reports: the
 * note, the system and shell, the SSH aliases and volumes where turned on, and command names. The
 * text must be exactly what {@link renderMachineContext} words for some facts; a description from an
 * older probe, which also named the host, login user and home directory, never qualifies.
 * @param text - A `muse:machine` section recorded in the session.
 * @param note - The deployment note in effect.
 * @param scope - Whether SSH aliases and volumes may be reported.
 * @returns whether the text may stay in the history sent to the model.
 */
export function machineContextWithin(text: string, note: string, scope: Omit<ProbeScope, 'tools'>): boolean {
  const lines = text.split('\n')
  if (lines.shift() !== HEADER) return false
  if (note.length > 0 && lines.splice(0, note.split('\n').length).join('\n') !== note) return false
  if (lines.length === 0) return note.length > 0
  const system = SYSTEM_LINE.exec(lines.shift() ?? '')
  if (system === null) return false
  const os = system[1] ?? UNKNOWN
  const facts: { os: string; shell: string; ssh?: string[]; volumes?: string[]; tools: string[]; missing: string[] } = {
    os: os === UNKNOWN ? '' : os, shell: system[2] ?? '', tools: [], missing: [],
  }
  let line = lines.shift()
  if (line !== undefined && (line === SSH_NONE || (line.startsWith(SSH_PREFIX) && line.endsWith(SSH_SUFFIX)))) {
    if (!scope.sshHosts) return false
    facts.ssh = line === SSH_NONE ? [] : line.slice(SSH_PREFIX.length, -SSH_SUFFIX.length).split('、')
    line = lines.shift()
  }
  if (line?.startsWith(VOLUMES_PREFIX) === true && line.endsWith('。')) {
    if (!scope.volumes) return false
    const listed = line.slice(VOLUMES_PREFIX.length, -1)
    facts.volumes = listed === '无' ? [] : listed.split('、')
    line = lines.shift()
  }
  if (line?.startsWith(TOOLS_PREFIX) === true && line.endsWith('。')) {
    const [found = '', missing] = line.slice(TOOLS_PREFIX.length, -1).split(MISSING_SEPARATOR)
    facts.tools = found === '无' ? [] : found.split('、')
    facts.missing = missing === undefined ? [] : missing.split('、')
    line = lines.shift()
  }
  return line === undefined && renderMachineContext(note, facts) === text
}

/**
 * Read a signal's state after an await, when it may have aborted since the last check.
 * @param signal - the signal to read.
 * @returns whether it has aborted.
 */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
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

/** Runtime-context snapshots the session has committed and not yet shadowed, in commit order. */
const snapshotNodesSchema = zod.object({
  nodes: zod.array(zod.object({
    seq: zod.number().int().nonnegative(),
    id: zod.string(),
    /** The snapshot's `muse:machine` text, or null when it has none. */
    machine: zod.string().nullable(),
  })),
})
type SnapshotNodes = zod.infer<typeof snapshotNodesSchema>

/** Whether a message comes from the agent loop's runtime context, under any form. */
function isRuntimeContext(source: MessageSource): boolean {
  // The agent loop's published declarations omit the module that declares this kind, so it is compared as text.
  const kind: string = source.kind
  return kind === 'runtime-context'
}

/** The contributions of a runtime-context snapshot; undefined for any other source or form. */
function snapshotSectionsOf(source: MessageSource): readonly ContextSnapshotSection[] | undefined {
  return isRuntimeContext(source) && 'form' in source && source.form === 'snapshot' ? source.sections : undefined
}

/**
 * The snapshots one session still carries. A replacement that cites a tracked snapshot removes it;
 * a replacement that is itself a snapshot is tracked again under its own sequence. The state grows
 * with the snapshots in the history, which compaction shadows.
 */
const snapshotNodesProjection = {
  key: 'museMachineSnapshots',
  stateVersion: 1,
  stateSchema: snapshotNodesSchema,
  init: () => ({ nodes: [] }),
  apply: (state: SnapshotNodes, event: SessionEvent): SnapshotNodes => {
    const shadowed = new Set<number>(isReplacementSurfaceEvent(event) ? event.sourceEventSeqs ?? [] : [])
    const kept = state.nodes.filter(node => !shadowed.has(node.seq))
    if (event.type === 'user/message' && isRuntimeContext(event.data.source)) {
      const machine = snapshotSectionsOf(event.data.source)?.find(section => section.name === MACHINE_CONTEXT)?.text ?? null
      return { nodes: [...kept, { seq: event.seq, id: event.data.id, machine }] }
    }
    return kept.length === state.nodes.length ? state : { nodes: kept }
  },
} satisfies ProjectionDefinition<'museMachineSnapshots', SnapshotNodes>

/** The closing tag the agent loop puts after a snapshot's sections. */
const SNAPSHOT_END = '\n</system-reminder>'

/** The agent loop's escaping of closing tags inside a snapshot's joined sections. */
function snapshotBody(sections: readonly ContextSnapshotSection[]): string {
  return sections.map(section => section.text).join('\n\n').replace(/<\/system-reminder\s*>/giu, tag => `<\\${tag.slice(1)}`)
}

/**
 * Copy a recorded snapshot with another machine description, keeping its wording, its other
 * sections and its identity.
 * @param message - The snapshot as the model receives it.
 * @param machine - The description to put in place of the recorded one.
 * @returns the replacement, or undefined when the message is not a snapshot framed as the agent loop frames one.
 */
function withMachineContext(message: UserMessage, machine: string): UserMessage | undefined {
  const [block] = message.content
  const recordedSections = snapshotSectionsOf(message.source)
  if (message.content.length !== 1 || block?.type !== 'text' || recordedSections === undefined) return undefined
  const recorded = `${snapshotBody(recordedSections)}${SNAPSHOT_END}`
  if (!block.text.endsWith(recorded)) return undefined
  const sections = recordedSections.map(section => section.name === MACHINE_CONTEXT ? { name: section.name, text: machine } : section)
  return freezeMessage({
    ...message,
    content: [{ ...block, text: `${block.text.slice(0, -recorded.length)}${snapshotBody(sections)}${SNAPSHOT_END}` }],
    source: { ...message.source, sections },
  })
}

/**
 * Replace earlier snapshots whose machine description reports more than the current configuration.
 *
 * The agent loop treats the last snapshot it saw committed as the one it compares the next context
 * with. So whenever an earlier snapshot is replaced, the snapshot latest in the history is committed
 * again last, unchanged when its own description already qualifies. Each replacement follows a
 * `compaction/prune` event that prices the replaced snapshot.
 * @param ctx - Preset scope with the token meter.
 * @param session - The session about to send its next request.
 * @param nodes - The session's tracked snapshots.
 * @param current - The description to put in place of a disallowed one.
 * @param within - Whether a recorded description may stay.
 * @returns how many disallowed descriptions were replaced.
 * @throws when a disallowed snapshot cannot be read back, is framed otherwise, or a replacement is refused.
 */
function replaceDisallowedSnapshots(ctx: Context, session: Session, nodes: SnapshotNodes['nodes'], current: string,
  within: (text: string) => boolean): number {
  const disallowed = (machine: string | null): boolean => machine !== null && machine !== current && !within(machine)
  if (!nodes.some(node => disallowed(node.machine))) return 0
  const position = new Map<number, number>(session.surface.nodes.map((seq, index) => [seq, index]))
  const present = nodes.filter(node => position.has(node.seq))
    .sort((left, right) => (position.get(left.seq) ?? 0) - (position.get(right.seq) ?? 0))
  const latest = present.at(-1)
  if (!present.some(node => disallowed(node.machine))) return 0
  const messages = new Map<string, UserMessage>(session.deriveMessages().flatMap(message => message.role === 'user' ? [[message.id, message] as const] : []))
  let replaced = 0
  for (const node of present) {
    const redact = disallowed(node.machine)
    if (!redact && node !== latest) continue
    const message = messages.get(node.id)
    if (message === undefined) throw new Error(`runtime-context snapshot at seq ${String(node.seq)} is not in the derived history`)
    const replacement = redact ? withMachineContext(message, current) : message
    if (replacement === undefined) throw new Error(`runtime-context snapshot at seq ${String(node.seq)} is not framed as a snapshot`)
    const seq = SessionSeq(node.seq)
    session.append('compaction/prune', {
      shadowedRange: { start: seq, end: seq },
      shadowedSeqs: [seq],
      shadowedTokenCount: ctx.tokenMeter.estimateMessage(message),
    })
    session.append('user/message', replacement, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
    if (redact) replaced++
  }
  return replaced
}

/**
 * Register the machine context and keep its facts current for the lifetime of `ctx`.
 *
 * A probe runs when the preset mounts and again on the first request after `refreshIntervalMs`.
 * The context text is whatever the latest finished probe reported; the agent loop appends a new
 * snapshot to the session log when it changes. A missing `shell` service, a rejected command or a
 * failed command keeps the previous facts and never fails a request; a probe that names no shell
 * logs one warning until a later probe names it again. After the other `agent/pre-step` listeners
 * admit a step, earlier snapshots whose description this configuration would not report are
 * replaced with the current description, or with an unknown system when nothing is known yet. A
 * failed replacement is logged, and descriptions that still need replacing are tried again before
 * the next step.
 * @param ctx - Preset scope; disposal cancels a running probe and removes the context and the hook.
 * @param input - Deployment note, command names, optional facts and timing.
 * @returns once the first probe finished or `firstProbeWaitMs` elapsed.
 * @throws when a command name or a duration is invalid, or the snapshot projection cannot register.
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
  let shellUnnamed = false
  const snapshots: ProjectionHandle<SnapshotNodes> = await ctx.sessionProjections.register(snapshotNodesProjection)

  const probe = (): Promise<void> => {
    running ??= Promise.resolve().then(async () => {
      try {
        if (disposed.signal.aborted) return
        const shell = ctx.get('shell')
        if (shell === undefined) return
        const spec = shell.resolve({ command, timeoutMs: config.probeTimeoutMs, signal: disposed.signal })
        const result = await (await shell.execute(spec)).result()
        if (isAborted(disposed.signal) || result.exitCode !== 0 || result.timedOut || result.aborted || result.stdout.truncated) return
        const next = parseFacts(result.stdout.text, config)
        if (next === undefined) return
        facts = next
        if (next.shell.length === 0 && !shellUnnamed) ctx.logger.warn('machine probe named no shell: neither ps nor $0 reported one')
        shellUnnamed = next.shell.length === 0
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
  const within = (text: string): boolean => machineContextWithin(text, config.note, config)
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const described = renderMachineContext(config.note, facts)
    const current = described.length > 0 ? described : renderMachineContext('', { os: '', shell: '', tools: [], missing: [] })
    try {
      replaceDisallowedSnapshots(ctx, agent.session, snapshots.stateOf(agent.session).nodes, current, within)
    } catch (error: unknown) {
      ctx.logger.warn(`machine context kept an earlier snapshot it should replace: ${error instanceof Error ? error.message : String(error)}`)
    }
    return decision
  })

  const waited = new AbortController()
  try {
    await Promise.race([probe(), delay(config.firstProbeWaitMs, undefined, { signal: waited.signal })])
  } finally {
    waited.abort()
  }
}
