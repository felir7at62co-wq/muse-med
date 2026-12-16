/**
 * Drama gate: the short-drama pipeline's hard rules as a tool-dispatch
 * interceptor rather than prompt discipline.
 *
 * `tools/pre-execute` hands this plugin the tool name and the already-parsed
 * arguments, and a host-plane plugin may read files, so the rules that are
 * genuinely decidable live here: a paid Jubian method must carry an idempotency
 * key, a write into the workshop's shot scripts and matched JSON must use
 * structurally valid duration fields and JSON, a paid storyboard submission must follow a recorded
 * `official=true` asset, and creating a new billed asset must follow a fresh,
 * fully disposed reconcile of the project against the remote project's
 * already-selected assets. Everything that needs pixels, taste, or a judgement
 * about the story stays in the shot-script skill.
 *
 * The plugin is a preset row: it is mounted for the drama session only, so no
 * other conversation pays for the checks. What it cannot decide is recorded in
 * the package README.
 *
 * @module @deepseek-ai/dsh-guard-drama
 */

import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import z from '@deepseek-ai/schemastery'
// Type-only: resolves the `tools` service and the `tools/pre-execute` waterfall.
import type {} from '@deepseek-ai/dsh-tools'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import { evaluateCall, warningProject } from './rules.ts'
import { captureWarningScope, recordEpisodeWarnings } from './episode-warnings.ts'
import type { GateCall, GateReader, RuleSwitches } from './rules.ts'

export { evaluateCall } from './rules.ts'
export type { GateCall, GateDecision, GateReader, RuleSwitches } from './rules.ts'
export { checkMatchedJsonText, checkShotScriptText, countEffectiveChars, requiredSeconds } from './shot-script.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'drama-gate'

/**
 * Hard dependency. `tools` owns the `tools/pre-execute` waterfall this plugin
 * intercepts and the registry view it consults before explaining a retired tool
 * name; without it there is nothing to gate.
 */
export const inject = ['tools']

/** Plugin config, validated by the same-named schemastery schema plus the load-time checks in `apply`. */
export interface Config {
  /**
   * Absolute workspace root used only when the session states no working
   * directory of its own (default: none). The session's own cwd always wins,
   * because treating a configured root as stronger would read one conversation's
   * project while judging another's call.
   */
  workspaceRoot?: string
  /** Directory name below the workspace root that holds the drama projects (default `short-drama`). */
  workshopDir?: string
  /** Absolute project root that overrides the workshop-root derivation (default: none). */
  projectRoot?: string
  /** Refuse a Jubian write/paid method that carries no `idempotency_key` (default `true`). */
  idempotencyKey?: boolean
  /** Refuse a write/edit that would land an invalid shot script or matched JSON (default `true`). */
  shotScript?: boolean
  /** Refuse a paid storyboard submission while no `official=true` asset record exists (default `true`). */
  officialAssets?: boolean
  /**
   * Refuse creating billed assets — `jubian_video` `image_generate` or `image_generate_batch` — until
   * the project root holds a fresh `_probe/asset-reconcile.json` that is
   * `ready` and fully disposed (default `true`). The manifest records what this
   * pipeline generated, not what the Jubian project already has, so the evidence
   * is what keeps an existing asset from being regenerated.
   */
  reconcileFirst?: boolean
  /** Explain a call to a retired MUSE tool name instead of a bare `UNKNOWN_TOOL` (default `true`). */
  museToolNames?: boolean
}

export const Config: z<Config> = z.object({
  workspaceRoot: z.string().default(''),
  workshopDir: z.string().default('short-drama'),
  projectRoot: z.string().default(''),
  idempotencyKey: z.boolean().default(true),
  shotScript: z.boolean().default(true),
  officialAssets: z.boolean().default(true),
  reconcileFirst: z.boolean().default(true),
  museToolNames: z.boolean().default(true),
})

/**
 * The production reader: ordinary host filesystem reads, never a write and
 * never a throw. A half-written project is a normal state during a pipeline
 * run, so an unreadable path answers "unknown" instead of failing the call.
 */
const HOST_READER: GateReader = {
  readText(path) {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return undefined
    }
  },
  listDirectoryNames(path) {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
    } catch {
      return []
    }
  },
}

/**
 * Reject a `workshopDir` that is not exactly one relative directory name.
 * A separator, an absolute path, or a dot segment would let configuration move
 * the gate's idea of the workshop outside the workspace it is meant to judge.
 * @param value - the configured directory name.
 * @returns the validated name.
 */
function validatedWorkshopDir(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || isAbsolute(trimmed) || /[\\/]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new Error(`drama-gate: workshopDir must be one relative directory name, got ${JSON.stringify(value)}`)
  }
  return trimmed
}

/**
 * Reject a configured root that is not absolute.
 * @param label - the config field name used in the failure message.
 * @param value - the configured path, possibly empty.
 * @returns the trimmed absolute path, or an empty string when unconfigured.
 */
function validatedRoot(label: string, value: string): string {
  const trimmed = value.trim()
  if (trimmed.length > 0 && !isAbsolute(trimmed)) {
    throw new Error(`drama-gate: ${label} must be an absolute path, got ${JSON.stringify(value)}`)
  }
  return trimmed
}

function insideReference(root: string, path: string): boolean {
  const distance = relative(root, path)
  return distance !== '..' && !distance.startsWith('..' + sep) && !isAbsolute(distance)
}

function localReferenceOnly(root: string, call: GateCall): boolean {
  const args = call.arguments as Record<string, unknown> | undefined
  const method = args?.method
  const speech = call.toolName === 'audio_transcribe'
    && method !== 'inspect' && method !== 'offline' && method !== 'pronunciation'
  const upload = call.toolName === 'jubian_asset' && (method === 'upload_audio' || method === 'upload_reference'
    || method === 'register' && args?.asset_type === 4)
  if (!speech && !upload && call.toolName !== 'drama_tos_upload') return false
  const cwd = call.sessionCwd
  const project = speech ? args?.project : args?.project_dir
  const files = Array.isArray(args?.files) ? args.files.map((entry: { path?: unknown } | null) => entry?.path) : []
  const inputs: readonly unknown[] = Array.isArray(args?.inputs) ? args.inputs : []
  const paths = [args?.input, args?.audio_path, args?.image_path, args?.file_path, args?.receipt, ...inputs, ...files]
  const base = typeof project === 'string' && isAbsolute(project) ? project : cwd
  if (!base || !isAbsolute(base)) return true
  const directory = typeof project === 'string' ? resolve(base, project) : base
  const candidates = [cwd, directory, ...paths.filter((path): path is string => typeof path === 'string')
    .map(path => speech ? resolve(directory, path) : resolve(path))]
  try {
    const actualRoot = realpathSync.native(root)
    return candidates.some(path => path !== undefined
      && (insideReference(root, path) || insideReference(actualRoot, realpathSync.native(path))))
  } catch (_error) {
    return true
  }
}

/**
 * Install the gate's pre-execute interceptor.
 * @param ctx - plugin context; the listener is scoped to it and disposed with it.
 * @param config - validated {@link Config}; the path fields are re-checked fail-loud here.
 */
export function apply(ctx: Context, config: Config): void {
  // schemastery's .default() guarantees the fields are set after validation.
  const workshopDir = validatedWorkshopDir(config.workshopDir as string)
  const configuredRoot = validatedRoot('workspaceRoot', config.workspaceRoot as string)
  const projectRoot = validatedRoot('projectRoot', config.projectRoot as string)
  const referenceRoot = validatedRoot('MUSE_REFERENCE_MEDIA_EGRESS_ROOT', process.env.MUSE_REFERENCE_MEDIA_EGRESS_ROOT ?? '')
  const switches: RuleSwitches = {
    idempotencyKey: config.idempotencyKey as boolean,
    shotScript: config.shotScript as boolean,
    officialAssets: config.officialAssets as boolean,
    reconcileFirst: config.reconcileFirst as boolean,
    museToolNames: config.museToolNames as boolean,
  }

  const pipeline = new ToolExecutionPipeline(ctx)
  const refreshed = new WeakSet<ToolExecution>()
  const notices = new WeakMap<ToolExecution, NonNullable<Awaited<ReturnType<typeof captureWarningScope>>>>()
  ctx.on('tools/pre-execute', async (exec: ToolExecution, next): Promise<PreToolDecision> => {
    const call = {
      toolName: exec.name,
      arguments: exec.arguments,
      reader: HOST_READER,
      switches,
      sessionCwd: exec.agent?.session.header.cwd,
      configuredRoot,
      workshopDir,
      projectRoot,
      registered: ctx.tools.get(exec.name, exec.agent) !== undefined,
    }
    if (referenceRoot && localReferenceOnly(referenceRoot, call)) {
      return { kind: 'deny', reason: '复刻素材仅限本地，或无法核实文件所在目录。未外发。请使用 offline 本机识别，已有转写用 inspect 只读查询。' }
    }
    let decision = evaluateCall(call)
    if (decision.kind === 'deny' && decision.refreshProject !== undefined
      && ctx.tools.executable('drama_assets', exec.agent, exec.toolSet) !== undefined) {
      // Keep the dispatcher's scoped tool set and cancellation. The paid tool's
      // frozen schema does not describe the read-only child operation.
      const { schema: _paidSchema, ...parentContext } = exec
      const prepared = await pipeline.prepare({
        ...parentContext,
        name: 'drama_assets', callId: ToolCallId(`${exec.callId}/asset-reconcile`), parent: exec.token,
        arguments: { method: 'reconcile', project_dir: decision.refreshProject },
      })
      const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
      const readback = await pipeline.complete(prepared.exec, outcome)
      if (readback.isError) return { kind: 'deny', reason: `${decision.reason} 本次自动对账失败：${readback.error.message}` }
      decision = evaluateCall({ ...call, requireReconcileIdentity: true })
      if (decision.kind === 'allow') refreshed.add(exec)
    }
    // A refusal never delegates: `next()` would let a later listener allow a call
    // this gate already proved wrong.
    if (decision.kind === 'deny') return { kind: 'deny', reason: decision.reason }
    const target = warningProject(call)
    if (target) {
      try {
        const scope = await captureWarningScope(exec.arguments, target.project, target.workspace)
        if (scope) notices.set(exec, scope)
      } catch (error) { ctx.logger.warn('未能读取本集提醒归属：%s', error) }
    }
    return await next()
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const response = await next()
    const refreshedHere = refreshed.delete(exec)
    if (response.kind !== 'accept') return response
    const note = { type: 'text' as const,
      text: '放行提醒：本次付费操作前已调用 drama_assets method=reconcile 刷新同项目对账，并从文件复核通过。' }
    const scope = notices.get(exec)
    if (scope && !result.isError) {
      try { await recordEpisodeWarnings(scope, response.value ?? result.value, refreshedHere ? note.text : undefined) }
      catch (error) { ctx.logger.warn('逐集提醒写入失败：%s', error) }
    }
    if (!refreshedHere) return response
    if (response.value === undefined) return { ...response, content: [...response.content ?? result.content, note] }
    return { ...response, additionalContexts: [...response.additionalContexts ?? [],
      createUserMessage({ source: { kind: 'tool', callId: exec.callId }, content: [note] })] }
  })
}
