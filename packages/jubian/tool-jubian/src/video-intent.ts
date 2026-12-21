/** Project-scoped operator intent at the point where a new provider video job can start. */
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, readdirSync, readFileSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type {} from '@deepseek-ai/dsh-user-questions'
import { basename, dirname, isAbsolute, join, relative, sep, win32 } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { episodeNumber } from '@deepseek-ai/dsh-jubian-api'
import { JubianError, type BudgetDecision, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { assertProposalExposure, assertRequestReservation } from './request-exposure.ts'
import { assignedOrder, boardContext, boardEvidence, boardMention, boardRequest, nextBoardOrder, postProductionOrder,
  reconciledOrder, reduceBatch, splitAssignments, type BoardMatch } from './board-intent.ts'
import { z } from 'zod'
import { boundedPackOrder, canProposeVideoBatch, dispatchOrder, episodeOrder, packIntervalOrder,
  isOrder, preparationEpisode, requestSufficiency, trialSubject } from './episode-order.ts'
import { actionRecordGuidance, existingVideoUpscaleGuidance } from './video-scope-recovery.ts'
import { assertSeriesEpisode, frozenSeriesBounds } from './video-series-scope.ts'
import { bindCollectiveCards, deliveryNote, existingVideoUpscaleOnly, explicitProjectCeiling, finishingRole, narrowPlan,
  operatorBoundary, operatorEvidence,
  operatorParts, operatorProof, operatorSelection, preparedSelection, proposalRelation, replacementPack, revisePack, statusAside,
  videoProjectRedirect, videoProposalHasOtherPurpose, withinSelection } from './operator-boundary.ts'
import { progressAside } from './progress-aside.ts'

const requestedVideoModel = z.object({ modelId: z.string(), resolution: z.string(), platformId: z.string().optional() })
const explicitIds = z.array(z.number().int().positive()).nonempty()
const packBounds = z.object({ first: z.number().int().positive(), last: z.number().int().positive(), only: explicitIds.optional() })
const packSelection = z.union([z.number().int().positive(), packBounds]).nullable()

function includesPack(selection: z.infer<typeof packSelection>, pack: number | undefined): boolean {
  if (selection === null) return true
  if (typeof selection === 'number') return pack === selection
  return pack !== undefined && Number.isSafeInteger(pack) && pack >= selection.first && pack <= selection.last
    && (!selection.only || selection.only.includes(pack))
}

function includesSelection(previous: z.infer<typeof packSelection>, next: z.infer<typeof packSelection>): boolean {
  if (next === null) return true
  if (typeof next === 'number') return includesPack(previous, next)
  if (next.only) return next.only.every(id => includesPack(previous, id))
  if (previous && typeof previous === 'object' && previous.only) {
    return previous.only.filter(id => id >= next.first && id <= next.last).length === next.last - next.first + 1
  }
  return includesPack(previous, next.first) && includesPack(previous, next.last)
}
const grant = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project'), first: z.number().optional(), last: z.number().optional() }),
  z.object({ kind: z.literal('prepared'), round: z.string(), unique: z.literal(true).optional(),
    presented: z.object({ path: z.string(), episode: z.number().int().positive().optional(),
      pack: z.number().int().positive().optional() }).optional() }),
  z.object({ kind: z.literal('episodes'), first: z.number(), last: z.number(), pack: packSelection,
    packOrderId: z.string().min(1).optional(),
    ordinal: z.boolean().optional(),
    actionOnly: z.literal(true).optional(),
    missingOnly: z.literal(true).optional(),
    voice: z.object({ name: z.string(), file: z.string(), call: z.string().optional(), receipt: z.string().optional() }).optional(),
    priorRound: z.string().min(1).optional(),
    maxCents: z.number().int().positive().optional(),
    currentEpisodeCap: z.literal(true).optional(),
    frozen: z.object({ scriptId: z.number().int().positive(), storyboardId: z.number().int().positive(),
      requestId: z.string().min(1) }).optional(),
    only: z.array(z.number().int().positive()).optional(), directory: z.string().optional(), serialDelivery: z.union([z.literal(true), z.literal('candidate')]).optional(),
    boundProjectRequired: z.literal(true).optional(), projectName: z.string().optional(),
    model: requestedVideoModel.optional(), episodeBudgetCents: z.number().int().positive().optional() }),
  z.object({ kind: z.literal('storyboard'), id: z.number() }),
  z.object({ kind: z.literal('storyboards'), ids: explicitIds }),
  z.object({ kind: z.literal('retry'), id: z.number() }),
])
const archiveProof = z.object({ project: z.string().min(1), draft: z.string().min(1), receipt: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u) })
const stageRequest = z.object({ method: z.literal('stage_delivery'), project: z.string().min(1), episode: z.number().int().positive() })
const manifestName = z.string().max(128).regex(/^[\p{L}\d_-]+\.json$/iu)
const batchFilter = z.object({ scriptId: z.number().int().positive().optional(), modelId: z.string().optional(),
  manifest: manifestName.optional(),
  title: z.string().optional(),
  voice: z.boolean(), sceneAndCast: z.boolean(), resolution: z.string().optional(), maxCents: z.number().int().positive().optional() })
const proposalLimit = z.object({ kind: z.literal('episodes'), first: z.number(), last: z.number(),
  shot: explicitIds.optional(),
  pack: packBounds.nullable(), only: z.array(z.number()).optional(), continuation: z.literal(true).optional(),
  filtered: batchFilter.optional(),
  requestedModelId: z.string().optional() })
const stateSchema = z.object({ cwd: z.string().nullable(), inherited: z.number(), human: z.boolean(), grant: grant.nullable(),
  projectId: z.number().nullable(), excluded: z.array(z.number()), messageId: z.string().nullable(),
  grantId: z.string().nullable(), clarify: z.union([z.boolean(), proposalLimit]),
  clarifyCount: z.number().int().positive().nullable().optional(),
  singleCandidate: z.literal(true).optional(),
  previewRequest: z.union([z.literal(true), boardEvidence.shape.objects]).optional(),
  presentedPreviews: z.array(z.string()).max(2).optional(),
  boundary: operatorBoundary.optional(),
  evidence: operatorEvidence.optional(),
  prepared: operatorSelection.optional(), board: boardEvidence.optional(), interrupted: z.boolean().optional(),
  parkedEpisodes: z.array(z.number().int().positive()).nonempty().optional(),
  parkedPack: z.object({ pack: z.number().int().positive(), source: z.string(), selection: z.string() }).optional(),
  pausedPlainSource: z.string().min(1).optional(),
  pausedBudget: z.literal(true).optional(),
  projectCeilings: z.array(z.object({ source: z.string().min(1), cents: z.number().int().positive(),
    project: z.number().int().positive().nullable() })).optional(),
  startEpisode: z.number().nullable(),
  episodeCount: z.number().nullable(), scopeSourceId: z.string().nullable(),
  serialPresentations: z.record(z.string(), z.object({ file: z.string(), seq: z.number(), archive: archiveProof.optional() })),
  candidateStageCalls: z.record(z.string(), stageRequest), retainBoundGrant: z.boolean(), paidScopeSeen: z.literal(true).optional(),
  projectRedirect: z.object({ source: z.string(), scriptId: z.number().int().positive().nullable() }).optional(),
  scopeNote: z.object({ source: z.string(), kind: z.enum(['paused', 'quote_only', 'preparation_only', 'upscale_only']) }).optional() })
type State = z.infer<typeof stateSchema>
type Grant = z.infer<typeof grant>
type IntentReader = Pick<ProjectionHandle<State>, 'stateOf'>

const projectConfig = z.object({ jubian_script_id: z.union([z.number(), z.string().regex(/^\d+$/u)]),
  project_bible: z.object({ title: z.string().optional().catch(undefined) }).optional().catch(undefined) })
const presentedEvent = z.object({
  type: z.literal('deliverables/presented'),
  data: z.object({ files: z.array(z.object({ path: z.string() })) }),
})
const presentedEventType: string = presentedEvent.shape.type.value
const preparedPreviewName = /^storyboard-[1-9]\d*-[a-f0-9]{12}\.storyboard-native\.prepared\.json$/u
/** Guidance when the current instruction refers to a preview with no verified native presentation. */
export const previewPresentationRequired = '缺少原会话上一轮展示的唯一同版原生预览。先只读核对原卡、原键及展示记录；不要自行重建旧授权。'
const stagedOutput = z.object({ method: z.literal('stage_delivery'), ok: z.literal(true), project: z.string().min(1),
  episode: z.string().regex(/^\d+$/u), delivery_package: archiveProof.omit({ project: true }).extend({
    video: z.string().min(1), status: z.literal('candidate'),
  }) })
const stageText = z.tuple([z.object({ type: z.literal('text'), text: z.string() })])
const stageDispatch = z.object({ rootCallId: z.string(), parentCallId: z.string(), subCallId: z.string(),
  name: z.literal('drama_render'), arguments: z.unknown() })
const stageSubcall = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tool/ptc-dispatch-start'), data: stageDispatch }),
  z.object({ type: z.literal('tool/ptc-dispatch'), data: stageDispatch.extend({ content: z.unknown(), isError: z.boolean() }) }),
])
const contextDirectory = (root: string) => join(root, 'video-episode-contexts')
const contextPath = (root: string, sessionId: string, messageId: string) =>
  join(contextDirectory(root), createHash('sha256').update(JSON.stringify([sessionId, messageId])).digest('hex') + '.json')

const manifestItems = z.object({ video_previews: z.array(z.object({ idempotency_key: z.string().min(1) })).min(1).max(100) })

function verifiedManifest(directory: string, name: string) {
  const path = join(directory, name)
  const entry = lstatSync(path)
  if (!entry.isFile() || entry.size > 2 * 1024 * 1024) throw new Error('invalid manifest')
  const bytes = readFileSync(path)
  const items = manifestItems.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))).video_previews
  const keys = new Set(items.map(item => item.idempotency_key))
  if (keys.size !== items.length) throw new Error('duplicate manifest entries')
  return { hash: createHash('sha256').update(bytes).digest('hex'), keys }
}

function assertManifest(path: string, cwd: string, name: string, keys: ReadonlySet<string>) {
  try {
    const current = verifiedManifest(cwd, name)
    if (current.hash === readFileSync(path + '.manifest', 'utf8')
      && [...keys].every(key => current.keys.has(key))) return
  } catch {}
  throw new JubianError('INVALID_ARGUMENT', '无法核实原消息发出时的清单、文件已变或预览键不符。请核对工作区原文件和原单，不要重建同名文件代替。')
}

const instructionFile = (root: string, sessionId: string) => contextPath(root, sessionId, '') + '.latest'
const instructionDigest = (messageId: string) => createHash('sha256').update(messageId).digest('hex')

/**
 * Keep a denial witness outside the replayable conversation. Only a live operator event advances it.
 * @param root - Private ledger directory.
 * @param sessionId - Session that received the event.
 * @param state - Projection immediately after the operator message.
 */
export function recordVideoInstruction(root: string, sessionId: string, state: State): void {
  const file = instructionFile(root, sessionId)
  if (!state.grant && !state.clarify && !state.interrupted && !lstatSync(file, { throwIfNoEntry: false })) return
  mkdirSync(contextDirectory(root), { recursive: true })
  writeFileSync(file, state.messageId ? instructionDigest(state.messageId) : '', { mode: 0o600, flush: true })
}

function assertLatestInstruction(root: string, sessionId: string, messageId: string | null): void {
  const file = instructionFile(root, sessionId)
  let recorded: string
  try {
    for (const directory of [root, contextDirectory(root)]) {
      const parent = statSync(directory, { throwIfNoEntry: false })
      if (!parent) return
      if (!parent.isDirectory()) throw new Error('invalid instruction directory')
    }
    const entry = lstatSync(file, { throwIfNoEntry: false })
    if (!entry) return
    if (!entry.isFile()) throw new Error('invalid instruction record')
    recorded = readFileSync(file, 'utf8')
  } catch {
    throw new JubianError('INVALID_ARGUMENT', '无法核实最新制作指令的原始记录。请保留原预览，核对已有订单，不要重发。')
  }
  if (!messageId || recorded !== instructionDigest(messageId)) {
    throw new JubianError('INVALID_ARGUMENT', '本机记录了更新的制作指令或无法核实最新记录。请先核对当前任务和已有订单，不得按旧记录补发。')
  }
}

/** Native archive or presentation the Host must independently verify before advancing a paid series. */
export interface SerialDeliveryEvidence {
  readonly session: Agent['session']
  readonly projectDir: string
  readonly scriptId: number
  readonly episode: number
  readonly file: string
  /** A successful native stage_delivery result for a candidate workflow. */
  readonly archive?: z.infer<typeof archiveProof>
  readonly signal: AbortSignal
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Verify the staged video, draft and review behind the native archive or formal presentation.
     * @mode serial
     * @param evidence - Native evidence in the session and project that own the serial run.
     */
    'jubian/verify-serial-video-delivery'(evidence: SerialDeliveryEvidence): Promise<true | undefined>
  }
}

const childProjects = z.array(z.object({ path: z.string(), script: z.number().int().positive() }))
const directoryHelp = '当前会话没有覆盖该项目目录。请在包含 project_config.json 的项目文件夹中新建制作会话，再指定集数。无需修改审批设置。'
/** A read-only check found several project folders eligible for operator selection. */
export class ProjectSelectionRequired extends JubianError {}

/** The requested destination does not match the project on the original preview. */
export class VideoProjectRedirectMismatch extends JubianError {
  constructor() {
    super('INVALID_ARGUMENT', '最新指令已指向其他项目，不能用这里的预览申请新订单。先只读核对目标项目和工作区，保留原项目的预览与订单，不自动换绑。')
  }
}

/** A local action record could not corroborate the replayed scope. */
export class ActionRecordError extends JubianError {
  /** The precise local record failure to report without exposing filesystem paths. */
  readonly reason: keyof typeof actionRecordGuidance

  constructor(reason: keyof typeof actionRecordGuidance) {
    super('INVALID_ARGUMENT', actionRecordGuidance[reason])
    this.reason = reason
  }
}
const choiceHelp = '请在提交时确认本次项目；无法选择时，请在目标项目目录新建会话。无需修改审批设置。'

function projectContainers(directory: string) {
  const roots = [directory]
  for (const folder of [join(directory, 'short-drama'), join(directory, 'projects'), join(directory, 'short-drama', 'projects')]) {
    if (!roots.includes(dirname(folder))) continue
    const stat = lstatSync(folder, { throwIfNoEntry: false })
    if (stat?.isDirectory() && realpathSync.native(folder) === folder
      && !lstatSync(join(folder, 'project_config.json'), { throwIfNoEntry: false })) roots.push(folder)
  }
  return roots
}

function childCandidates(directory: string) {
  const projects: z.infer<typeof childProjects> = []
  let remaining = 256
  for (const root of projectContainers(directory)) {
    const entries = readdirSync(root, { withFileTypes: true })
    remaining -= entries.length
    if (remaining < 0) return []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const path = join(root, entry.name)
      const file = join(path, 'project_config.json')
      const stat = lstatSync(file, { throwIfNoEntry: false })
      if (!stat) continue
      if (!stat.isFile() || stat.size >= 1024 * 1024 || dirname(realpathSync.native(path)) !== root) return []
      const parsed = projectConfig.parse(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')))
      projects.push({ path, script: Number(parsed.jubian_script_id) })
    }
  }
  return childProjects.parse(projects)
}

async function verifyChildProject(file: string, directory: string, target: VideoPaymentTarget,
  choose: ((labels: string[]) => Promise<string | undefined>) | undefined, signal: AbortSignal, exactProject = false) {
  const stop = () => new JubianError('INVALID_ARGUMENT', directoryHelp)
  const saved = await readFile(file + '.children', 'utf8').catch(() => '')
  if (lstatSync(join(directory, 'project_config.json'), { throwIfNoEntry: false })) throw stop()
  const external = !saved
  const projects = saved ? childProjects.parse(JSON.parse(saved)) : []
  if (external) {
    const roots = await readFile(file + '.roots', 'utf8').catch(() => '')
    if (!roots) throw stop()
    const path = realpathSync.native(target.projectDir)
    const known = z.array(z.string()).parse(JSON.parse(roots))
    if (!known.includes(path) && !known.includes(directory)) throw stop()
    projects.push({ path, script: target.scriptId })
  }
  const current = projects.find(item => item.script === target.scriptId && sameVideoProjectDirectory(item.path, target.projectDir))
  if (!current || realpathSync.native(current.path) !== current.path) throw stop()
  const entry = lstatSync(join(current.path, 'project_config.json'), { throwIfNoEntry: false })
  if (!entry?.isFile() || entry.size >= 1024 * 1024) throw stop()
  const config = projectConfig.parse(JSON.parse((await readFile(join(current.path, 'project_config.json'), 'utf8')).replace(/^\uFEFF/u, '')))
  if (Number(config.jubian_script_id) !== current.script) throw stop()
  const workspace = realpathSync.native(directory)
  if (!external && !projectContainers(workspace).includes(dirname(current.path))) throw stop()
  if (exactProject || projects.length === 1 && !external) return
  const path = file + '.selection'
  const selected = () => readFile(path, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw stop()
    return null
  })
  let picked = await selected()
  if (picked === null) {
    if (!choose) throw new ProjectSelectionRequired('INVALID_ARGUMENT', choiceHelp)
    picked = await withFileLock(path, async () => {
      const prior = await selected()
      if (prior !== null) return prior
      const labels = projects.map(item => `${external ? item.path : relative(workspace, item.path)} · ${item.script}`)
      const answer = await choose(labels)
      const value = JSON.stringify(projects[labels.indexOf(String(answer))] ?? null)
      await writeFileAtomic(path, value, { mode: 0o600 })
      return value
    }, { signal, waitMs: 5 * 60_000 })
  }
  if (picked !== JSON.stringify(current)) throw new JubianError('INVALID_ARGUMENT',
    '本批未选择当前项目，保留预览。请按已选项目继续，或重新指定项目和集数。')
}

/** Capture the original project when a human specifies production or one half of a bounded plan.
 * @param root - Host-owned ledger root.
 * @param sessionId - Session receiving the operator's instruction.
 * @param state - Newly folded operator message with an active grant, episode start or count.
 * @param registered - Existing workspace roots known to the Host before the request.
 */
export function captureEpisodeContext(root: string, sessionId: string, state: State, registered: readonly string[] = []): void {
  const name = typeof state.clarify === 'object' && state.clarify.filtered?.manifest
  if (name && state.cwd && state.messageId) {
    try {
      mkdirSync(contextDirectory(root), { recursive: true })
      const path = contextPath(root, sessionId, state.messageId) + '.manifest'
      const file = verifiedManifest(state.cwd, name)
      if (file.keys.size === state.clarifyCount) writeFileSync(path, file.hash, { flag: 'wx', mode: 0o600 })
    } catch { return }
  }
  const packOrderId = state.grant?.kind === 'episodes' ? state.grant.packOrderId
    : state.board?.mode === 'execute' ? state.board.source : undefined
  if (packOrderId && packOrderId === state.messageId) {
    try {
      mkdirSync(contextDirectory(root), { recursive: true })
      const frozen = state.grant?.kind === 'episodes' && state.grant.frozen
      if (frozen && frozen.requestId === state.messageId) {
        const key = readFileSync(latestPreview(root, sessionId, frozen.scriptId, frozen.storyboardId), 'utf8')
        writeFileSync(contextPath(root, sessionId, frozen.requestId) + '.preview', key, { flag: 'wx', mode: 0o600 })
      }
      writeFileSync(contextPath(root, sessionId, packOrderId) + '.pack', scopeWitness(state),
        { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return
    }
  }
  if (!state.cwd || !state.grantId || state.grantId !== state.messageId || state.retainBoundGrant
    || (!state.grant && !state.board && !state.prepared && !state.clarify
      && state.startEpisode === null && state.episodeCount === null)) return
  // Capture the file identity now; looking up the project during a later request could bind it to a different series.
  try {
    if (!lstatSync(join(state.cwd, 'project_config.json'), { throwIfNoEntry: false })) {
      const continuation = typeof state.clarify === 'object' && (state.clarify.continuation || state.clarify.filtered?.scriptId)
      if (!continuation && (!state.grant || !['episodes', 'storyboard', 'storyboards', 'project'].includes(state.grant.kind))) return
      const directory = realpathSync.native(state.cwd)
      const candidates = childCandidates(directory)
      if (!candidates.length && registered.length && (continuation || state.grant?.kind === 'episodes')) {
        const paths = [...new Set(registered.filter(path => isAbsolute(path)))]
        if (paths.length) {
          mkdirSync(contextDirectory(root), { recursive: true })
          writeFileSync(contextPath(root, sessionId, state.grantId) + '.roots', JSON.stringify(paths), { flag: 'wx', mode: 0o600 })
        }
      }
      if (candidates.length) {
        mkdirSync(contextDirectory(root), { recursive: true })
        writeFileSync(contextPath(root, sessionId, state.grantId) + '.children', JSON.stringify(candidates), { flag: 'wx', mode: 0o600 })
      }
      return
    }
    const fd = openSync(join(state.cwd, 'project_config.json'), 'r'), bytes = Buffer.alloc(1024 * 1024)
    let length: number
    try { length = readSync(fd, bytes, 0, bytes.length, 0) } finally { closeSync(fd) }
    if (length === bytes.length) return
    const parsed = projectConfig.parse(JSON.parse(bytes.subarray(0, length).toString('utf8').replace(/^\uFEFF/u, '')))
    const projectId = Number(parsed.jubian_script_id)
    if (!Number.isSafeInteger(projectId) || projectId < 1) return
    const name = state.grant?.kind === 'episodes' ? state.grant.projectName : state.board?.terms.title
    if (name !== undefined) {
      const title = productionText(parsed.project_bible?.title ?? '').toLowerCase()
      const directory = productionText(basename(win32.basename(state.cwd))).toLowerCase()
      if (state.boundary || state.board ? name !== (title || directory)
        : name !== title && name !== directory && !(name.length >= 2 && title.startsWith(name))) return
    }
    mkdirSync(contextDirectory(root), { recursive: true })
    // Exclusive creation preserves the first binding. Quoted text permits exact comparison even after a truncated write.
    const original = contextPath(root, sessionId, state.grantId)
    writeFileSync(original, JSON.stringify(String(projectId)), { flag: 'wx', mode: 0o600 })
    const ceiling = state.projectCeilings?.at(-1)
    if (ceiling?.source === state.grantId && (ceiling.project === null || ceiling.project === projectId)) {
      writeFileSync(original + '.project-ceiling', JSON.stringify(ceiling.cents), { flag: 'wx', mode: 0o600, flush: true })
    }
    if (state.grant?.kind === 'episodes') {
      writeFileSync(original + '.episode', JSON.stringify(projectId), { flag: 'wx', mode: 0o600 })
    }
    if (state.grant?.kind === 'project') frozenSeriesBounds(root, sessionId, state.grantId, projectId, state.cwd, state.grant.last)
  } catch { /* An absent original snapshot keeps any dependent paid request closed. */ }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { jubianPaidVideoIntent: State }
}

// Recognize complete, scoped commands, not verbs found in quoted scripts, questions, budget amounts or stage descriptions.
// Unrecognized instructions leave the prepared previews available, and a direct scoped command can authorize the batch.
function productionText(text: string): string {
  return text.normalize('NFKC').trim().replace(/[零〇一二两三四五六七八九十百千]+/gu, (token, start: number, message: string) => {
    if (/\d/u.test(message.charAt(start - 1))) {
      return token === '两' && /^个整集/u.test(message.slice(start + 1, start + 5)) ? '集共2' : token
    }
    const after = message.slice(start + token.length, start + token.length + 6)
    if (token === '两' && /^集/u.test(after)) {
      const before = message.slice(0, start).trimEnd()
      const child = /^集\s*[-_的]?\s*(?:P\d|第)/iu.test(after)
      const relative = /[这那前后共计第集]$/u.test(before) || !child && /(?:的|做|制作|生成)$/u.test(before)
      if (!relative) return '共2'
    }
    if (token.length > 1 && token.endsWith('两') && /^个(?:整|完整的?)集/u.test(after)
      && /[、,与和及]/u.test(message.charAt(start - 1))) {
      const last = episodeNumber(token.slice(0, -1))
      if (last) return String(last) + '集共2'
    }
    // In conversation "五六集" is an estimate, even though a manuscript may label episode 56 that way.
    if (token.length > 1 && !/[十百千]/u.test(token)) return token
    return String(episodeNumber(token) ?? token)
  })
}

function assetCardProposal(text: string): z.infer<typeof proposalLimit> | undefined {
  const order = text.replace(/\s+/gu, '').replace(/^【/u, '').replace(/[。!]+$/u, '')
    .replace(/[,;]?】?,?(?:注意,?)?(?:这部剧)?(?:不用|无需|不要)转高清$/u, '').replace(/[,;]?】$/u, '')
  const parts = order.split(/[,;]/u).filter(Boolean)
  const tail = parts.at(-1)
  if (tail && /^(?:随后|然后|再)?(?:把|将)?视频(?:片段)?下载(?:下来)?并剪辑成剪映草稿(?:[A-Za-z]:[\\/][^,;]+)?$/u.test(tail)) parts.pop()
  const core = parts.join(',')
  if (/[?？否不勿别]|暂停|取消|示例|引用|如果|等待|确认|预算|只做|先做|跳过|排除/u.test(core)) return
  const prefix = /^(?:请|帮我)?(?:在剧变[-—]([\p{L}\d·_]{2,48})的)?(第?\d+集?(?:[-–—~至到]第?\d+集)?)(?:当中|中)?,?/u.exec(core)
  if (!prefix) return
  const cards = /^(?:把|将)?(?:有?所有|全部)?(?:已?放入|已绑定|已添加|有)(?:资产|素材)的(?:提示词卡片|分镜卡片?|卡片)(?:都|全部)?(?:提交)?生成视频$/u
  if (!cards.test(core.slice(prefix[0].length))) return
  const selection = episodeOrder(String(prefix[2]), 'limit')
  if (!selection) return
  return { ...selection, pack: null, filtered: { voice: false, sceneAndCast: false, ...(prefix[1] ? { title: prefix[1] } : {}) } }
}

function filteredProposal(text: string): z.infer<typeof proposalLimit> | undefined {
  if (text.length <= 4096) {
    const missing = /^(?:请|帮我)?(?:只|仅)?(?:生成|补齐|补做|提交)\s*(第[\d、,和及与到至~–—第集\s-]+集)的?(?:缺包|缺失的?包|未完成的?包)[。.!]?$/u.exec(text)
    if (missing) {
      const selection = episodeOrder('生成' + String(missing[1]))
      return selection && { ...selection, filtered: { voice: false, sceneAndCast: false } }
    }
    const proposal = assetCardProposal(text)
    if (proposal) return proposal
  }
  if (text.length > 4096 || /[?？“”"'‘’]|不|勿|别|先|禁止|取消|暂停|等待|确认|假如|如果|报价|预览|示例|询价/u.test(text)) return
  const bound = /(?:已经?|都已)?绑(?:定好?|好)/u
  const unmade = /(?:尚未|未|还没|没有|没)生成/u
  const action = /提交生成|生成|提交/u
  if (!bound.test(text) || !unmade.test(text)) return
  const rest = text.replace(/^授权提交\s*:\s*/u, '').replace(unmade, '').replace(bound, '')
  if (!action.test(rest)) return
  const range = /第?\s*\d+\s*(?:集?\s*[-~至到–—]\s*第?\s*\d+\s*)?集/u
  const selection = episodeOrder(range.exec(rest)?.[0] ?? '', 'limit')
  if (!selection) return
  const project = /(?:[\p{L}\d]{1,60}\s*)?\(\s*script\s*(\d+)\s*\)|(?:项目(?:编号|号)?|script)\s*[:#]?\s*(\d+)/iu
  const model = /(?:按|用|使用)\s*([a-z][a-z0-9._-]*)(?:\s*\/\s*|\s+)(\d{3,4}p)/iu
  const price = /(?:预计费用|费用|预估费用|预计|预估|预算)\s*(?:约|为)?\s*(\d+(?:\.\d{1,2})?)\s*元/u
  const script = project.exec(rest), video = model.exec(rest), quote = price.exec(rest)
  const remaining = rest.replace(project, '').replace(model, '').replace(price, '').replace(range, '').replace(action, '')
    .replace(/麻烦你?|请|帮我|给我|把|将|全部|所有|已经|人物|角色|场景|声线|分镜卡?|视频包?|卡片?|直接|1起|批量|且|并|但|和|的|都|[、,，。.!！\s]/gu, '')
  if (remaining) return
  const parsed = batchFilter.safeParse({ voice: text.includes('声线'), sceneAndCast: /人物|角色/u.test(text) && text.includes('场景'),
    ...(script ? { scriptId: Number(script[1] ?? script[2]) } : {}),
    ...(video ? { modelId: video[1], resolution: video[2] } : {}),
    ...(quote ? { maxCents: Math.round(Number(quote[1]) * 100) } : {}) })
  return parsed.success ? { ...selection, pack: null, filtered: parsed.data } : undefined
}

function listedIds(items: string[], token: RegExp): number[] | null {
  const ids = new Set<number>()
  for (const item of items) {
    const match = token.exec(item.trim())
    if (!match) return null
    const id = Number(match[1])
    if (!Number.isSafeInteger(id) || id < 1) return null
    ids.add(id)
  }
  return [...ids]
}

function command(text: string): Grant | null {
  const action = text.replace(/[。.!！]$/u, '').replace(/^(?:请|麻烦)(?:你)?\s*/u, '')
    .replace(/^帮我\s*/u, '').replace(/^(?:现在就|现在)[,，\s]*/u, '').replace(/[,，]?\s*并导出剪映草稿$/u, '')
  const [main, ...tail] = action.split(/[,，。]\s*/u)
  const full = /^(?:全自动|无人值守|自动)?(?:开始)?(?:制作|生成|跑完|完成)(?:本项目的?|本剧的?)?(?:整部剧|整剧|全剧|全季)(?:的?视频|并交付)?$/u
  const finish = /^(?:请)?(?:把|将)?这部(?:(\d+)集的?)?(?:剧|短剧)(?:(?:从头到尾|全部|全都|整部|全自动)(?:做完|跑完|生成完|制作完|完成)|做成整部成片)$/u
  const end = finish.exec(String(main))
  const script = /^按(?:定稿|(?:已)?确定|(?:已)?确认)的?剧本(?:制作|生成)第\s*(\d+)\s*集?\s*(?:至|到|[-~–—])\s*第?\s*(\d+)\s*集(?:并交付)?$/u.exec(String(main))
  if (end || script || full.test(String(main))) {
    const lower = Number(script?.[1] ?? 1), lastText = script?.[2] ?? end?.[1]
    const last = lastText === undefined ? undefined : episodeNumber(lastText)
    if (lower < 1 || lastText !== undefined && (!last || last > 9999 || last < lower)) return null
    if (!tail.length) return { kind: 'project', ...(lower > 1 ? { first: lower } : {}), ...(last ? { last } : {}) }
    const limit = /^(?:但)?(?:从第?(\d+)集?开始[,，]?)?(?:先(?:只)?做|只要|这次最多)(\d+)集$/u.exec(tail.join(','))
    if (!limit) return null
    const first = Number(limit[1] ?? lower), count = Number(limit[2]), capped = Math.min(last ?? 9999, first + count - 1)
    return first >= lower && count > 0 && capped >= first ? { kind: 'project', first, last: capped } : null
  }
  const exact = /^(?:提交(?:生成)?分镜卡|重试(?:原)?任务)\s*#?(\d+)$/u.exec(action)
  if (exact && Number.isSafeInteger(Number(exact[1])) && Number(exact[1]) > 0) {
    return { kind: action.startsWith('重试') ? 'retry' : 'storyboard', id: Number(exact[1]) }
  }
  const cards = /^(?:帮忙\s*)?(?:只|仅)?提交(?:生成)?分镜卡\s*/u.exec(action)
  if (cards) {
    const list = action.slice(cards[0].length)
    const ids = listedIds(list.split(/(?:[、,和及与]|\r?\n)\s*(?:提交(?:生成)?分镜卡)?/u), /^#?(\d+)$/u)
    return ids && { kind: 'storyboards', ids }
  }
  const shot = /^(?:先)?(?:只|仅)?(?:跑|提交生成|提交|生成)\s*(?:ep)?(\d+)[- ]?p(\d+)$/iu.exec(action)
  if (shot) return command(`生成第${shot[1]}集第${shot[2]}镜`)
  const ep = /^(?:无人值守|自动)?\s*(?:直接|只|仅)?(?:生成|提交|制作|做)\s*EP\s*(\d{1,4})(?:\s*[-~至到–—]\s*(?:EP\s*)?(\d{1,4}))?$/iu.exec(action)
  if (ep) {
    const first = Number(ep[1]), last = Number(ep[2] ?? first)
    return first > 0 && last >= first ? { kind: 'episodes', first, last, pack: null } : null
  }
  const selection = episodeOrder(action)
  if (selection) return selection
  const subject = '第?\\s*0*(\\d+)\\s*集(?:第\\s*(\\d+)\\s*(?:镜|包)|[ -]*P(\\d+))'
  const generate = '(?:生成(?:视频)?|制作(?:成片)?|提交(?:(?:视频)?生成)?|生出来|做成成片|做完|做)'
  const prefix = '^(?:全自动|无人值守|自动)?\\s*(?:直接|继续|先只|先|只)?\\s*'
  const sample = '(?:\\s*看(?:看|1下)?效果)?'
  const match = new RegExp(prefix + '(?:把|将)?\\s*' + subject + '\\s*' + generate + '(?:1下)?' + sample + '$', 'iu').exec(action)
    ?? new RegExp(prefix + '(?:开始)?' + generate + subject + '(?:的?视频|的?成片)?' + sample + '$', 'iu').exec(action)
  if (!match) return null
  const first = Number(match[1]), pack = Number(match[2] ?? match[3])
  return Number.isSafeInteger(first) && first > 0 && Number.isSafeInteger(pack) && pack > 0
    ? { kind: 'episodes', first, last: first, pack } : null
}

function episodeBudget(clause: string): number | undefined {
  const match = /^(?:每集|单集)(?:(?:基础)?视频)?预算(?:上限(?:为)?|不超过|最多)?\s*(\d+)(?:\.(\d{1,2}))?\s*元$/u.exec(clause)
  if (!match) return
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(cents) && cents > 0 ? cents : undefined
}

function naturalEpisodeOrder(text: string): Grant | undefined {
  const clauses = text.split(/[。,;\n]/u).map(clause => clause.trim()).filter(Boolean)
  let action = clauses.shift()?.replace(/^(?:请|麻烦)(?:你)?\s*/u, '') ?? ''
  const heading = /^(?:启动|开始|派发)无人值守制作任务$/u.test(action)
  if (heading) action = clauses.shift() ?? ''
  const reference = /^(?:按|照)(?:参考片|原片)(?:的)?节奏\s*/u
  const guided = reference.test(action)
  action = action.replace(reference, '')
  if (action === '按默认交付标准' || guided && !action) action = clauses.shift() ?? ''
  action = action.replace(/的?候选成片(?:和|与|及)同版剪映草稿$/u, '')
  const modelPrefix = /^(?:使用|用)\s*HappyWan\s*480p\s*/iu
  const modelInAction = modelPrefix.exec(action)
  if (modelInAction) action = action.slice(modelInAction[0].length)
  action = action.replace(/^(无人值守)?做完这部剧(?=第)/u, (_verb, mode: string | undefined) => (mode ?? '') + '做完')
  const modelClause = clauses.find(clause => /^(?:使用|用)\s*HappyWan\s*480p(?:\s*无人值守制作)?$/iu.test(clause))
  const model = modelInAction || modelClause ? { modelId: 'happywan', resolution: '480p' } : undefined
  const named = /^生成(?:《([^《》]+)》的?|([\p{L}\p{N}·_-]{2,40})的)第\s*(\d+)\s*集$/u.exec(action)
  const fromScript = /^(?:按|照)(?:已)?定稿(?:剧本)?(?:把|将)?第\s*(\d+)\s*集(?:做完|制作完成|做成成片|做成可交付的?成片)$/u.exec(action)
    ?? /^(?:按|照)(?:已)?定稿(?:剧本)?(?:制作|生成)第\s*(\d+)\s*集(?:并交付)?$/u.exec(action)
  const range = /^(?:按|照)(?:已)?(?:定稿(?:剧本)?|剧本)从第\s*(\d+)\s*集(?:做到|制作到|生成到)第\s*(\d+)\s*集$/u.exec(action)
  const commandScope = command(action)
  const episodes = commandScope?.kind === 'episodes' ? commandScope : undefined
  const first = Number(named?.[3] ?? fromScript?.[1] ?? range?.[1] ?? episodes?.first)
  const last = Number(range?.[2] ?? (named || fromScript ? first : episodes?.last))
  if (!Number.isSafeInteger(first) || first < 1 || !Number.isSafeInteger(last) || last < first
    || (!heading && !guided && !model && !named && !fromScript && !range && clauses.length === 0)
    || (episodes !== undefined && (episodes.pack !== null || episodes.only !== undefined))) return
  let serialDelivery: true | 'candidate' | undefined
  let episodeBudgetCents: number | undefined
  for (const clause of clauses) {
    if (clause === modelClause || /^(?:交付成片(?:(?:和|与|及|、)(?:同版)?(?:剪映)?草稿)?|(?:不|无需)转高清)$/u.test(clause)) continue
    if (clause === '人工终审后正式交付') continue
    if (episodeBudgetCents !== undefined && /^(?:含(?:合理)?返工|(?:合理)?返工包含在内)$/u.test(clause)) continue
    const budget = episodeBudget(clause)
    if (budget !== undefined && episodeBudgetCents === undefined) {
      episodeBudgetCents = budget
      continue
    }
    if (serialDelivery === undefined) {
      if (/^每集(?:候选(?:成片)?)?(?:归档|完成归档)后再(?:做|制作|生成)下[一1]集$/u.test(clause)) {
        serialDelivery = 'candidate'
        continue
      }
      if (/^(?:每集正式交付后再做下[一1]集|逐集验收通过后再继续|逐集交付)$/u.test(clause)) {
        serialDelivery = true
        continue
      }
    }
    return
  }
  const projectName = (named?.[1] ?? named?.[2])?.trim().toLowerCase()
  return { kind: 'episodes', first, last, pack: null, boundProjectRequired: true,
    ...(projectName ? { projectName } : {}), ...(model ? { model } : {}), ...(serialDelivery ? { serialDelivery } : {}),
    ...(episodeBudgetCents !== undefined ? { episodeBudgetCents } : {}) }
}

// A count is not an ordinal. Keep the operator's two pieces of evidence until both are available,
// then freeze the inclusive interval once. Replays never slide it relative to the pack being sent.
function countInstruction(text: string, state: State): Pick<State, 'grant' | 'startEpisode' | 'episodeCount' | 'scopeSourceId'>
  | { limited: Grant } | undefined {
  const action = text.replace(/[。.!！]$/u, '').replace(/^(?:请|麻烦)(?:你)?\s*/u, '')
  const count = /^(?:本次|这次|本轮)?(?:先(?:只|仅|连续)?|连续|只|仅|最多|至多)?(?:做|制作|生成)(前?)(\d+)集$/u
  const start = /^(?:本项目|当前项目)?从第?(\d+)集?(?:开始|起)/u.exec(action)
    ?? (state.episodeCount === null ? null : /^第(\d+)集$/u.exec(action))
  const rest = start ? action.slice(start[0].length).replace(/^[,，\s]+/u, '') : action
  const requested = count.exec(rest) ?? (state.grant || state.startEpisode !== null || start
    ? /^(?:本次|这次|本轮)?(?:只要|最多|至多)(前?)(\d+)集$/u.exec(rest) : null)
  if ((!start || rest) && !requested) return
  const namedFirst = requested?.[1] === '前'
  if (namedFirst && (start || state.startEpisode !== null)) {
    return { grant: null, startEpisode: null, episodeCount: null, scopeSourceId: null }
  }
  if (namedFirst && !state.grant) return
  const plan = state.grant?.kind === 'episodes' && (namedFirst || start
    || state.grant.pack === null && (state.projectId !== null || state.grant.boundProjectRequired)) ? state.grant : undefined
  // A relative prefix cannot replace a card, retry or frozen series assignment with a fresh interval.
  if (namedFirst && state.grant && !plan) return { grant: null, startEpisode: null, episodeCount: null, scopeSourceId: null }
  const first = start ? episodeNumber(String(start[1])) : state.startEpisode ?? plan?.first ?? null
  const size = requested ? episodeNumber(String(requested[2])) : state.episodeCount
  if (first === undefined || size === undefined) return { grant: null, startEpisode: null, episodeCount: null, scopeSourceId: null }
  if (first === null || size === null) return { grant: null, startEpisode: first, episodeCount: size, scopeSourceId: null }
  const end = first + (size - 1)
  if (plan && Number.isSafeInteger(end)) {
    if (first < plan.first || first > plan.last || plan.serialDelivery && first !== plan.first) {
      return { grant: null, startEpisode: null, episodeCount: null, scopeSourceId: null }
    }
    return { limited: { ...plan, first, last: Math.min(plan.last, end) } }
  }
  return { grant: Number.isSafeInteger(end) ? { kind: 'episodes', first, last: end, pack: null } : null,
    startEpisode: null, episodeCount: null,
    scopeSourceId: (!start && state.startEpisode !== null) || (!requested && state.episodeCount !== null) ? state.grantId : null }
}

// A production brief names its project and episode interval separately from the affirmative payment sentence.
// Reject instructions containing a conflicting submit restriction. Other production and cost controls still run.
function handoverOrder(raw: string): { projectId: number; grant: Grant } | undefined {
  const lines = raw.trim().split(/\r?\n/u).map(line => line.trim())
  const [heading, project, ...steps] = lines
  const folder = /^在这个项目里(?:无人值守)?做完整部剧[：:]\s*(.+)$/u.exec(String(heading))?.[1]
  if (!folder || !isAbsolute(folder) || !project) return
  const range = /^剧变项目\s*(\d+)\s*《[^《》]+》[，,]\s*(只做\s*EP\s*\d+\s*[-~至到–—]\s*(?:EP\s*)?\d+)[。.]?$/iu.exec(project)
  if (!range) return
  const projectId = Number(range[1]), scope = command(String(range[2]))
  if (!Number.isSafeInteger(projectId) || projectId < 1 || scope?.kind !== 'episodes') return
  let submit = false
  let model: z.infer<typeof requestedVideoModel> | undefined
  for (const line of steps) {
    if (/^先读项目里的\s*交接单-HANDOVER\.md[，,]按里面的要求继续[：:]$/iu.test(line)) continue
    const settings = /^生成用\s*([\w.-]+)\s*\/\s*([\w-]+)\s*\/\s*(\d+p)\s*\/\s*9:16\s*\/\s*genType 3[（(]参考图[）)][。.]?$/u.exec(line)
    if (settings && !model) {
      model = { modelId: String(settings[1]), platformId: String(settings[2]), resolution: String(settings[3]) }
      continue
    }
    if (/^EP\d+\s*[一二三四五六七八九十\d]+张卡[（(]\d+(?:\/\d+)*[）)]已备好预览[，,]直接提交生成[；;。]?$/iu.test(line)) submit = true
    else if (!/^然后\s*EP\d+(?:、EP\d+)*\s*补\s*prepare_video\s*后提交[；;]再继续\s*EP\d+\s*起往后做。?$/iu.test(line)) return
    if ([...line.matchAll(/EP(\d+)/giu)].some(match => !selectedEpisode(scope, Number(match[1])))) return
  }
  if (submit) return { projectId, grant: { ...scope, directory: folder, model } }
}

function excludedEpisode(clause: string): number | undefined {
  const match = /^(?:第(\d+)集(?:(?:我|我们)(?:自己|手动)(?:做|制作)|不做|顺延|撤掉|取消|暂停)|(?:跳过|暂停|取消|撤掉|顺延)第(\d+)集)[。.!！]?$/u.exec(clause)
  return match ? episodeNumber(String(match[1] ?? match[2])) : undefined
}

const deliverySequence = /每集正式交付后[, \t]*再做下[一1]集|逐集验收通过后[, \t]*再继续/u
const serialReview = new RegExp('(?:^|[。,;\\n])\\s*(?:' + deliverySequence.source + ')\\s*(?=$|[。,;\\n])', 'u')

function productionBrief(text: string): { projectId: number; grant: Grant; excluded: number[] } | undefined {
  const t = text.normalize('NFKC')
  if (/^(?:请)?(?:分析|检查|看看|阅读|总结|复述|假设|如果|引用|示例)|```/u.test(t.trim())
    || !/(?:^|[。\n])实际付费生成已经授权[。\n]/u.test(t)
    || !/(?:^|[。\n])现在开始[。.!！]?$/u.test(t.trim())
    || /(?:暂停|暂缓|先不|不要|禁止|不得|不许|不可)(?:自动|再|直接|单独|擅自|付费|批量|实际|任何|本次|本轮|视频)*\s*(?:生成|提交|下单|付款|付费|执行)/u.test(t)
    || /仅预览|只预览|等我确认|手动提交|由我提交|以下是示例|举例说明|以下是引用|只授权|只允许|以下是参考/u.test(t)) return
  const matches = [...t.matchAll(/按顺序完成《[^》\n]+》第(\d+)[~至到–—-](\d+)集[,，][^。\n]*?剧变项目\s*(\d+)\s*[。\n]/gu)]
  const [target, duplicate] = matches
  if (!target || duplicate) return
  const first = Number(target[1]), last = Number(target[2]), projectId = Number(target[3])
  if (![first, last, projectId].every(n => Number.isSafeInteger(n) && n > 0) || first > last) return
  // A series brief may name the whole run, then authorize only a smaller first batch.
  const starts = new Set([...t.matchAll(/从第?([\d零〇一二两三四五六七八九十百千万亿几至到-]+)集?(?:开始|起)/gu)].map(m => Number(m[1])))
  const limitWords = /(?:(?:先(?:只|仅)?|只|仅|最多|至多)(?:做|制作|生成)|只要|最多|至多)前?([约大概\d零〇一二两三四五六七八九十百千万亿几至到-]+)集(左右|上下)?/gu
  const limits = [...t.matchAll(limitWords)].map(m => m[2] ? Number.NaN : Number(m[1]))
  const start = starts.values().next().value ?? first
  if (starts.size > 1 || !Number.isSafeInteger(start) || start < first || start > last ||
    !limits.every(size => Number.isSafeInteger(size) && size > 0)) return
  const length = Math.min(last - start + 1, ...limits)
  const unquoted = t.replace(/"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|《[^》]*》|〈[^〉]*〉|\x60[^\x60]*\x60/gu, ' ')
  const serialClause = /(?:^|[。,;\n])\s*(?:按\s*((?:\d+\s*[、,]\s*)+\d+)\s*)?逐集交付\s*(?=$|[。,;\n])/u.exec(unquoted)
  const serialHandoff = serialReview.test(unquoted)
  const candidateHandoff = /(?:^|[。,;\n])\s*每集候选(?:成片)?(?:完成归档|归档完成|归档)后[, \t]*(?:再)?(?:做|制作|生成)下[一1]集\s*(?=$|[。,;\n])/u
    .test(unquoted)
  const sequence = serialClause?.[1]?.split(/[、,]/u).map(Number)
  if (sequence && (sequence.length !== last - first + 1 || sequence.some((n, index) => n !== first + index))) return
  let lower = start, upper = start + (length - 1), episodeBudgetCents: number | undefined
  const excluded = new Set<number>()
  for (const part of unquoted.split(/[。,;\n]/u)) {
    const clause = part.trim().replace(/^(?:本轮|本次|这次)\s*/u, '')
    const skip = excludedEpisode(clause)
    if (skip !== undefined) excluded.add(skip)
    else if (/^(?:先[只仅]?|只|仅)(?:做|制作|生成)\s*第/u.test(clause)) {
      const limit = command(clause)
      if (limit?.kind !== 'episodes' || limit.only || limit.pack !== null
        || limit.first < lower || limit.last > upper) return
      lower = limit.first
      upper = limit.last
    } else if (/预算/u.test(clause)) {
      if (episodeBudgetCents !== undefined) return
      episodeBudgetCents = episodeBudget(clause)
      if (episodeBudgetCents === undefined) return
    } else if (/暂停|取消|跳过|暂缓|撤销|停止|不做|自己做|手动做|(?:只|仅|先)(?:做|制作|生成)\s*第|[?？]/u.test(clause)) return
  }
  if ((serialClause || serialHandoff || candidateHandoff) && lower !== start) return
  return { projectId, excluded: [...excluded], grant: { kind: 'episodes', first: lower, last: upper, pack: null,
    ...(episodeBudgetCents === undefined ? {} : { episodeBudgetCents }),
    ...(serialClause || serialHandoff ? { serialDelivery: true as const }
      : candidateHandoff ? { serialDelivery: 'candidate' as const } : {}) } }
}

// Require the sentence after a standalone dispatch heading to bind the workspace, project,
// script, and episode. Require explicit payment authorization in a separate sentence.
function unattendedEpisodeDispatch(text: string) {
  const input = text.trimStart()
  const heading = /^(?:请)?(?:启动|开始|派发)无人值守制作任务[。\n]\s*/u.exec(input)
  if (!heading) return
  const remainder = input.slice(heading[0].length)
  const request = new RegExp(
    /^(?:请)?派发(?:一项|一个)?制作任务[，,]\s*在工作区\s+([^。\r\n]+?)/.source
    + /\s+使用剧变项目\s*(\d+)[，,]\s*按\s+episodes[\\/](\d+)\.txt/.source
    + /\s*定稿生成第\s*(\d+)\s*集并交付成片和同版剪映草稿[。\n]/.source, 'u',
  ).exec(remainder)
  if (!request) return
  const [, directory, project, scriptEpisode, targetEpisode] = request
  const episode = Number(targetEpisode)
  if (!directory || Number(scriptEpisode) !== episode) return
  const tail = remainder.slice(request[0].length)
  const [authorization, duplicate] = tail.matchAll(/(?:^|[。\n])\s*明确授权剧变提交本集视频生成(?:、预算内的必要局部返工及同源高清)?(?=$|[。\n])/gu)
  if (!authorization || duplicate) return
  return { directory, projectId: Number(project), episode, tail }
}

function requestedDeliveryEpisode(text: string) {
  const request = productionText(text).replace(/^(?:请|麻烦)(?:你)?\s*/u, '')
  const unattended = new RegExp(
    /^(?:帮我\s*)?(?:(?:从主会话|在主会话(?:里)?)\s*)?(?:先|直接)?\s*(?:派发|启动|开始|做)/.source
    + /\s*(?:1个|1次|1项)?\s*无人值守(?:制作任务|做剧任务|制作)[,:、;\s]+/.source, 'u',
  ).exec(request)
  const target = unattended ? request.slice(unattended[0].length)
    : request.replace(/^从主会话(?:派发|安排)(?:1个)?(?:无人值守|全自动)?制作任务[, ]+/u, '')
  const match = /^(?:把|将)?《[^《》\n]+》\s*第\s*(\d+)\s*集\s*从(?:已)?定稿(?:剧本)?(?:做到|制作到|做成)(?:可交付(?:的?成片)?|交付成片)$/u.exec(target)
    ?? /^按(?:已)?定稿(?:剧本)?(?:把|将)?《[^《》\n]+》\s*第\s*(\d+)\s*集\s*(?:做成|制作成|生成)(?:可交付的?成片|交付成片)$/u.exec(target)
  return match ? { episode: Number(match[1]), unattended: unattended !== null } : undefined
}

// Delivery requirements and explicit exclusions can narrow a request. They cannot add another paid target.
function episodeDelivery(text: string): { projectId: number; grant: Grant } | undefined {
  const end = text.search(/[。\n]/u)
  if (end < 0) return
  const dispatch = unattendedEpisodeDispatch(text)
  const named = dispatch ? undefined : requestedDeliveryEpisode(text.slice(0, end))
  const episode = dispatch?.episode ?? named?.episode
  if (episode === undefined || !Number.isSafeInteger(episode) || episode < 1) return
  const unattended = dispatch !== undefined || named?.unattended === true
  const raw = dispatch?.tail ?? text.slice(end + 1), body = productionText(raw).replaceAll('\n', '。')
  // Find the project as a standalone instruction field; IDs in paths, budgets and delivery specs are unrelated.
  const projects = [...body.matchAll(/(?:^|[。,;])\s*剧变项目\s*(?:ID|编号)?\s*[:是为]?\s*(\d+)\s*(?=$|[。,;])/giu)]
  const projectId = dispatch?.projectId ?? Number(projects[0]?.[1])
  if (!Number.isSafeInteger(projectId) || projectId < 1) return
  // Preserve the actual path spelling, including full-width punctuation in directory names.
  const directories = [...raw.matchAll(/(?:^|[。；;，,\n])\s*工作区(?:目录|路径)?\s*(?:是|为|在|[:：])?\s*(.+?)(?=\s*[,，]\s*剧变项目|[。；;\n]|$)/gu)]
  if (dispatch) {
    if (directories.length || /剧变项目\s*(?:ID|编号)?\s*[:是为]?\s*\d+/iu.test(body)) return
  } else if (projects.length !== 1 || directories.length > 1) return
  if (unattended && /(?:只|仅)\s*(?:给出|提供|获取|查看)\s*(?:方案|报价|预览)/u.test(body)) return
  const directory = dispatch?.directory ?? directories[0]?.[1]?.trim()
  if (directory !== undefined && !isAbsolute(directory) && !win32.isAbsolute(directory)) return
  // This stop-and-report condition applies only when the order or charge is uncertain.
  // Evaluate unconditional refusals against the rest of the request.
  const paymentInstructions = unattended
    ? body.replace(/(^|[。,;、])\s*订单状态不明或无法可靠核对扣费时,\s*保留成果并报告(?=$|[。;])/u, '$1')
    : body
  const paymentRefusal = new RegExp(
    /(?:先别|先不|暂时不|暂不|暂缓|暂停|停止|不要|不能|不得|禁止|不许|不授权|不允许|不必|无需|勿|别|不)/.source
    + /[^。,;]{0,8}(?:付费|扣费|付款|下单|提交|生成|执行|动手|开工|出片|制作)/.source, 'u',
  )
  // A production brief is never a way to convert a request for review/quotation or a deferred purchase into payment.
  if (/[?？\x60“”「」"]|示例|举例|转述|假设|引用|仅作演示|仅作模拟/u.test(body)
    || /(?:待|等|经|需要?)(?:我|用户|人工|本人)(?:的|再次|另行)?(?:确认|同意|批准|授权|下一步|通知)|(?:确认|同意|批准)后再/u.test(body)
    || /(?:手动|由我|我自己|我来|我会)[^。,;]{0,8}(?:提交|生成|付费|下单)|(?:提交|下单|付费)[^。,;]{0,8}(?:我来|我自己|人工操作|先问我)/u.test(body)
    || paymentRefusal.test(paymentInstructions)
    || /(?:只|仅)(?:需|需要|做|想要|要)?(?:先)?(?:做|出|给|看)?(?:一下)?(?:准备|方案|规划|分析|报价|预览|分镜|建卡|改卡|查单|测试可行性)|只供参考/u.test(body)) return
  for (const clause of body.split(/[。,;]/u)) {
    if (/^(?:只|仅)(?:做|制作|生成|授权)第/u.test(clause.trim())
      && !new RegExp('^(?:只|仅)(?:做|制作|生成|授权)第0*' + String(episode) + '集$', 'u').test(clause.trim())) return
    const ordinals = [...clause.matchAll(/第\s*(\d+)\s*集/gu)].map(m => Number(m[1]))
    if (/^(?:别|不要|勿)(?:重做|提前开始)/u.test(clause.trim())) {
      const prior = /重做前(\d+)集/u.exec(clause)
      if (ordinals.includes(episode) || prior && Number(prior[1]) >= episode) return
    } else if (ordinals.some(n => n !== episode)) return
  }
  return { projectId, grant: { kind: 'episodes', first: episode, last: episode, pack: null, directory } }
}

function stageJson(text: string): unknown {
  if (text.length > 256 * 1024) return undefined
  try { return JSON.parse(text) }
  catch { return undefined }
}

/** The episode is in scope, but the declared audio input is not verified for the current card. */
export const voiceInputRequired = '已识别本集制作请求，尚未核实附件声线。保留原单和原键。核对原会话 upload_audio 回执、同角色时期的音频资产与摘要，'
  + '用 audio_preview / audio_apply 核对有台词的卡并回读，必要时免费重做预览。不要重复上传、用其他声线替代或重发订单。'
const voiceNote = /^([^@\r\n]+?)\s+@((?:[a-z]:[\\/]|\/)[^\s@<>|"*?]+\.wav)\s+是([\p{L}·]{1,30})的声线[。.]?$/iu
const fileIdentity = (path: string) => createHash('sha256').update(path).digest('hex')
const audioRequest = z.object({ method: z.literal('upload_audio'), audio_path: z.string() })
const audioReceipt = z.object({ materialType: z.literal('audio'), materialUrl: z.string().startsWith('https://'),
  sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/u), duration_verified: z.literal(true) })

function voiceReceipt(state: State, event: SessionEvent): State {
  const grant = state.grant
  if (grant?.kind !== 'episodes' || !grant.voice) return state
  const { name, file, call } = grant.voice
  if (event.type === 'tool/call' && event.data.name === 'jubian_asset') {
    const input = audioRequest.safeParse(stageJson(event.data.arguments))
    if (input.success && fileIdentity(input.data.audio_path) === file) {
      return { ...state, grant: { ...grant, voice: { name, file, call: event.data.callId } } }
    }
  }
  if (event.type !== 'tool/result' || event.data.message.toolCallId !== call) return state
  const message = event.data.message
  const text = stageText.safeParse(message.content)
  const uploaded = audioReceipt.safeParse(message.isError === false && text.success && stageJson(text.data[0].text))
  const receipt = uploaded.success && fileIdentity(JSON.stringify([uploaded.data.sha256.slice(7), uploaded.data.materialUrl]))
  return { ...state, grant: { ...grant, voice: { name, file, ...(receipt ? { receipt } : {}) } } }
}

function candidateStageEvent(state: State, event: SessionEvent, first: number, last: number): State {
  const remember = (key: string, args: unknown) => {
    const request = stageRequest.safeParse(args)
    if (!request.success || request.data.episode < first || request.data.episode > last) return state
    return { ...state, candidateStageCalls: { ...state.candidateStageCalls, [key]: request.data } }
  }
  const settle = (key: string, isError: boolean, content: unknown) => {
    const { [key]: request, ...candidateStageCalls } = state.candidateStageCalls
    if (request === undefined) return state
    const text = stageText.safeParse(content)
    if (isError || !text.success) return { ...state, candidateStageCalls }
    const staged = stagedOutput.safeParse(stageJson(text.data[0].text))
    if (!staged.success || Number(staged.data.episode) !== request.episode) return { ...state, candidateStageCalls }
    const { project, delivery_package: { video: file, draft, receipt, sha256 } } = staged.data
    return { ...state, candidateStageCalls, serialPresentations: { ...state.serialPresentations,
      [String(request.episode)]: { file, seq: event.seq, archive: { project, draft, receipt, sha256 } } } }
  }
  if (event.type === 'tool/call' && event.data.name === 'drama_render') {
    return remember(`native:${event.data.callId}`, stageJson(event.data.arguments))
  }
  if (event.type === 'tool/result') {
    const message = event.data.message
    return settle(`native:${message.toolCallId}`, message.isError !== false, message.content)
  }
  const nested = stageSubcall.safeParse(event)
  if (!nested.success) return state
  const { rootCallId, parentCallId, subCallId } = nested.data.data
  const key = `ptc:${JSON.stringify([rootCallId, parentCallId, subCallId])}`
  if (nested.data.type === 'tool/ptc-dispatch-start') return remember(key, nested.data.data.arguments)
  const request = stageRequest.safeParse(nested.data.data.arguments)
  const original = state.candidateStageCalls[key]
  const matching = request.success && original !== undefined
    && request.data.episode === original.episode && request.data.project === original.project
  return settle(key, nested.data.data.isError || !matching, nested.data.data.content)
}

function continuationEpisode(text: string): number | undefined {
  const action = text.replace(/\s+/gu, '').replace(/[。!]$/u, '')
    .replace(/^(?:麻烦|请)?你?(?:帮我)?(?:继续|接着|先)?(?:把|将)?/u, '')
  const match = /^(?:第(\d+)集(?:这1?集)?|(\d+)集这1?集|EP(\d+))(?:接着|继续)?(?:处理完|处理好|完成)(?:吧|了)?$/iu.exec(action)
  if (!match) return
  const episode = Number(match[1] ?? match[2] ?? match[3])
  if (Number.isSafeInteger(episode) && episode > 0) return episode
}

const intentFeedback = /^(?:你?收到(?:了?[吗嗎]|没|沒)|能正常提交[吗嗎]|好[的哒]?|收到|明白了?|谢谢你?|謝謝你?|辛苦了)$/u

function preservesVideoIntent(text: string, grant: Grant | null): boolean {
  if (/^(?:继续|继续制作|继续刚才的任务|continue)[。.!！]?$/iu.test(text)) return true
  const active = grant !== null
  const message = text.replace(/^不打[断斷]你?[\s,、]*/u, '')
    .replace(/^(?:我)?(?:只是?)?想?(?:请|請|麻烦|劳烦)?(?:你)?(?:帮我)?(?:询?[问問]|查[询看]?|核对)(?:1?下)?[\s,、]*/u, '')
  const clauses = message.split(/[\n,、。.!?~;…]+/u).map(value => value.trim()).filter(Boolean)
  if (!clauses.length) return false
  const status = /^(?:现在|現在|目前|当前|當前)?(?:什么进度|進度|进度|到哪1?步|还有多久|還有多久|还要多久|還要多久|怎么样|怎麼樣)(?:呢|如何|怎么样|怎麼樣|到哪)?了?$/u
  const wording = /^(?:我)?(?:这样|这么|這樣|這麼)(?:说|說|写|寫|发|發)?(?:行不行|可不可以|行吗|行嗎|对吗|對嗎|可以了?[吗嗎]|能[识識][别別][吗嗎])$/u
  const english = /^(?:how(?:'s| is) (?:it going|the progress)|any updates?|is (?:this|that) (?:ok|okay|fine)|thanks?|thank you)$/iu
  const japanese = /^(?:これで(?:いい|大丈夫)ですか|進捗はどうですか)$/u
  const progress = /^(?:做到哪(?:里|1步)?了?|做得怎么样了?|还有几集没做完|还需要多长时间|(?:预计)?什么时候能?(?:做完|交付)|(?:已经)?花了多少(?:钱)?|费用是?多少|费用和剩余时间分别是多少)(?:呢|啊)?$/u
  // Delivery notes change no generation parameters and confer no separate payment permission.
  const notes = message.replace(/^(?:继续原计划|补充1下),\s*/u, '').replace(/[。!]$/u, '').replace(/,\s*其他不变$/u, '')
  if ((grant?.kind === 'episodes' || grant?.kind === 'project')
    && notes.split(/[。,;!\n]+/u).every(note => deliveryNote.test(note.trim()))) return true
  return clauses.every((clause) => {
    const query = active ? clause.replace(/^(?:现在|目前|当前)?\s*第\s*\d+\s*集\s*/u, '') : clause
    return status.test(query) || active && (progress.test(query.replace(/^(?:现在|目前|当前)/u, ''))
      || wording.test(clause) || intentFeedback.test(clause) || english.test(clause) || japanese.test(clause))
  })
}

const productionQuantity = /^(?:(?:目前|现在|当前|已经)?(?:做|制作|生成|完成|处理)(?:了)?)(?:多少|几)(?:集|段|包|张|条)?(?:了|呢|吗)?$/u
const observedFailure = new RegExp(/^(?:我(?:发现|看到?|看见)|看起来)?(?:刚才|刚刚|这轮|本轮|上1?轮|之前)?/.source
  + /(?:运行|执行|提交|生成|制作|处理|任务)?(?:失败|报错|出错|没成功)(?:了)?$/.source, 'u')
const failureInquiry = new RegExp('^(?:' + /(?:请问)?是?(?:什么原因|原因是?什么|怎么回事|哪里(?:失败|出错|报错))/.source
  + '|' + /是?哪(?:个|1个)?(?:环节|阶段|步骤)(?:失败|出错|报错)/.source + ')(?:了|呢)?$', 'u')

function rangeReadbackQuestion(text: string): boolean {
  if (!text.endsWith('?')) return false
  const [first, second, extra] = text.slice(0, -1).split(/[,;。!\n]/u).map(part => part.replace(/\s+/gu, '')).filter(Boolean)
  if (!first || extra) return false
  if (!second) return productionQuantity.test(first) || first.startsWith('为什么') && observedFailure.test(first.slice(3))
  return observedFailure.test(first) && failureInquiry.test(second)
}

function activeSingleEpisode(state: State) {
  if (!state.cwd || !isAbsolute(state.cwd) || !state.human || !state.grantId || state.grantId !== state.messageId
    || state.interrupted || state.clarify || state.scopeSourceId || state.startEpisode || state.episodeCount
    || state.retainBoundGrant || state.excluded.length || state.prepared || state.previewRequest || liveTerms(state)) return
  const grant = state.grant
  if (grant?.kind === 'episodes' && grant.pack === null && grant.first === grant.last
    && !grant.only && !grant.priorRound && !grant.serialDelivery && !grant.model && !grant.frozen && !grant.projectName
    && !grant.boundProjectRequired && !grant.directory && !grant.episodeBudgetCents && !grant.maxCents
    && !grant.actionOnly && !grant.ordinal && !grant.missingOnly && !grant.voice && !state.board) return grant.first
  const board = state.board
  if (grant || board?.mode !== 'execute' || board.source !== state.messageId || !board.terms.missing
    || board.choice || board.inquiry || board.partialEpisode || board.uniquePreview || board.objects.counts.length) return
  const [episode, extra] = board.objects.points
  if (!extra && episode?.unit === 'episode' && episode.whole && !episode.negative && episode.values.length === 1) return episode.values[0]
}

function presentedFinalEpisode(files: { path: string }[], cwd: string, episode: number) {
  return files.some(({ path }) => {
    if (!isAbsolute(path)) return false
    const local = relative(cwd, path)
    if (isAbsolute(local) || local.startsWith('..' + sep)) return false
    const number = /^第(\d+)集\.mp4$/iu.exec(basename(path))?.[1]
    const folder = /^第\s*(\d+)\s*集$|^EP[ _-]?(\d+)$/iu.exec(basename(dirname(dirname(path))))
    return Number(number) === episode && Number(folder?.[1] ?? folder?.[2]) === episode
      && basename(dirname(path)) === '01_可交付视频'
  })
}

function supplementsVideoWorkflow(text: string) {
  if (/[?“”「」『』`]|第[^，,。;\n]{0,12}(?:集|镜|包|卡)|\b(?:EP|P)\d|项目|暂停|暂缓|取消|停止|等我|只预览|先看|先别|先不|如果|假如|能否|能不能|可不可以/iu.test(text)) return false
  const parts = text.split(/[,;。!\n]/u).map(part => part.trim())
  return parts.some(part => /^(?:先|接着|然后|再)?(?:使用|选用|采用|用|按|生成|提交生成|制作)[ \t]*(?:[a-z][\w.-]*[ /]+)?\d{3,4}p(?:视频|成片)?$/iu.test(part))
    && parts.some(part => /^(?:再|然后|最后|接着)?(?:先)?(?:建(?:分镜)?卡|绑(?:定)?(?:所有|全部)?的?资产|转高清|升高清|(?:拼|合成|导出)(?:高清)?(?:视频|成片))/u.test(part))
}

function namedBatch(text: string): { count: number; limit: z.infer<typeof proposalLimit> } | undefined {
  if (text.length > 4096) return
  const order = text.replace(/^「([^「」]+)」$/u, '$1')
  const match = new RegExp(
    /^在\s*(?:项目)?\s*(\d+)\s*按\s*(\S{1,128})\s*提交这?\s*(\d+)\s*张,\s*模型\s*/.source
    + /([a-z][a-z\d._-]{0,79}|2\.5)\s*\/\s*(\d{3,4}p),\s*上限\s*(\d+(?:\.\d{1,2})?)\s*元?[。.!]?$/.source, 'iu',
  ).exec(order)
  if (!match) return
  const count = Number(match[3])
  const filtered = batchFilter.safeParse({ voice: false, sceneAndCast: false, scriptId: Number(match[1]), manifest: match[2],
    modelId: match[4] === '2.5' ? 'doubao-seedance-2.5' : match[4], resolution: String(match[5]).toLowerCase(),
    maxCents: Math.round(Number(match[6]) * 100) })
  if (!filtered.success || count < 1 || count > 100) return
  return { count, limit: { kind: 'episodes', first: 1, last: Number.MAX_SAFE_INTEGER, pack: null, filtered: filtered.data } }
}

function episodeBatch(text: string) {
  const order = text.replace(/[。.!！]$/u, '').replace(/^(?:请|帮我)\s*/u, '')
    .replace(/^((?:EP\d+|第\d+集)\s*)只生成(?=\s*\d+个)/iu, '生成$1')
  const prefix = /^(?:用\s*([a-z][a-z0-9_.-]{1,80})\s*)?(?:把|将)?(提交生成|提交|生成)?\s*/u
  const episode = /(?:EP\s*(\d{1,4})(?!\d)|第\s*(\d{1,4})\s*集)\s*的?\s*(?:全部|只|仅)?\s*/u
  const quantity = /(\d{1,4})\s*(?:张(?:分镜卡|卡片?)|个?(?:视频)?包)\s*(?:校验通过就|全部|都|1起)?(提交生成|提交|生成)?$/u
  const match = new RegExp(prefix.source + episode.source + quantity.source, 'iu').exec(order)
  if (!match || Boolean(match[2]) === Boolean(match[6])) return
  const first = Number(match[3] ?? match[4]), count = Number(match[5])
  if (!first || !count) return
  return { count, limit: { kind: 'episodes' as const, first, last: first, pack: null,
    ...(match[1] ? { requestedModelId: match[1].toLowerCase() } : {}) } }
}

function liveTerms(state: State) {
  const terms = state.boundary ?? state.evidence?.relations
  return terms?.source === state.messageId ? terms : undefined
}

function scopeWitness(state: State) {
  if (state.board?.source === state.messageId) {
    return createHash('sha256').update(JSON.stringify([state.grantId, boardEvidence.parse(state.board)])).digest('hex')
  }
  if (state.grant?.kind === 'prepared' && state.grant.presented) {
    return createHash('sha256').update(JSON.stringify([state.grantId, state.grant.round, state.grant.presented])).digest('hex')
  }
  const boundary = liveTerms(state)
  if (!boundary) return JSON.stringify(state.grantId)
  const snapshot = operatorBoundary.parse(boundary)
  return createHash('sha256').update(JSON.stringify([state.grantId, snapshot])).digest('hex')
}

const actionPointer = (root: string, sessionId: string) => contextPath(root, sessionId, 'latest-action') + '.active'

/**
 * Only live operator turns may advance or retire a replayable checked-action witness.
 * @param root - Host ledger directory.
 * @param sessionId - Original operator session.
 * @param state - Projection following the operator event or workspace change.
 */
export function recordActionTurn(root: string, sessionId: string, state: State): void {
  const file = actionPointer(root, sessionId)
  const scope = liveTerms(state) ?? (state.board?.mode === 'execute' ? { ...state.board.terms, source: state.board.source } : undefined)
  const source = scope?.source ?? (state.grant?.kind === 'prepared' && state.grant.presented ? state.grantId : undefined)
  if (!source && !lstatSync(file, { throwIfNoEntry: false })) return
  mkdirSync(contextDirectory(root), { recursive: true })
  const current = !!source && source === state.messageId && !state.interrupted
  writeFileSync(file, current ? scopeWitness(state) : '', { mode: 0o600, flush: true })
  if (current && scope?.batchCeiling && !state.board?.spendingRound && state.grantId && state.grantId === state.messageId) {
    const path = contextPath(root, sessionId, state.grantId) + '.charges'
    if (!lstatSync(path, { throwIfNoEntry: false })) {
      writeFileSync(path, '[]', { mode: 0o600, flag: 'wx', flush: true })
    }
  }
}

/**
 * Read a request-specific ceiling without resetting it on retries or pack amendments.
 * @param state - Current operator projection.
 * @param root - Host ledger directory.
 * @param sessionId - Original operator session.
 * @returns Batch ledger location and limit in cents, if applicable.
 */
export function actionBudget(state: State, root: string, sessionId: string): { file: string; limit: number } | undefined {
  const limit = liveTerms(state)?.batchCeiling
  if (!limit || !state.grantId) return
  return { file: contextPath(root, sessionId, state.board?.spendingRound ?? state.grantId) + '.charges', limit }
}

/**
 * Project current human constraints only for checked native actions, never for legacy unscoped calls.
 * @param state - Current session projection.
 * @param match - Optional private join to the current provider inventory.
 * @returns An action-specific view without changing the persisted grant.
 */
export function actionState(state: State, match?: BoardMatch): State {
  const joined = match && state.board?.mode === 'execute' && state.board.source === state.messageId
    && state.messageId === match.boundary.source && state.grantId === state.messageId
  const scope = liveTerms(state) ?? (joined ? match.boundary : undefined)
  if (!scope || state.grant || !state.human || state.interrupted) return state
  const only = scope.slices.map(row => row.episode)
  return { ...state, boundary: scope, clarify: false, grant: {
    ...(joined ? { boundProjectRequired: true, ordinal: true } : {}),
    kind: 'episodes', first: Math.min(...only), last: Math.max(...only), only, pack: null, actionOnly: true,
    packOrderId: scope.source, ...(scope.missing ? { missingOnly: true } : {}),
    ...(scope.priorRound ? { priorRound: scope.priorRound } : {}),
    ...(scope.title ? { projectName: scope.title, boundProjectRequired: true } : {}),
    ...(scope.ceiling ? { maxCents: scope.ceiling } : {}),
    ...(scope.episodeCeiling ? { currentEpisodeCap: true, episodeBudgetCents: scope.episodeCeiling } : {}),
  } }
}

function productionInstruction(text: string) {
  const episode = text.replace(/([把将])(\d{2,4})整集/gu, '$1第$2集整集')
  return productionText(episode).replace(/每\s*1\s*(?=集|张|包|个(?:包|分包|分镜卡))/gu, '每')
}

function preparesAssetsOnly(text: string) {
  const compact = text.replace(/[\s。!]/gu, '').replace(requestSufficiency, '')
  const part = operatorParts.groupsOf(compact, true)?.rest ?? compact
  return /^(?:请|帮我|麻烦你?|先|只|仅|给|为|把|将|[◉◌]的?)*(?:上传)(?:这批|当前|现有|已备好|新的?)?(?:资产|素材|角色资料|图片|图像|声线)(?:到剧变)?$/u.test(part)
}

const readyClause = /^(?:已经?|先前)?(?:pre|预览|准备)(?:好|完成)了?的(?:分镜卡?|卡片?)?(?:可以|现在|直接)?提交(?:开始跑|生成|开跑)?了?$/iu
const quotedContent = /(?:[这那](?:句|段|条|些)(?:话|文字|内容)?|下(?:面|文)(?:的(?:话|内容|文字))?)/u
const transcription = /(?:抄写?|摘录|誊写|转写|复制|逐字记录)/u
const textTransfer = new RegExp('^(?:请|帮我|麻烦你?)*(?:[把将]' + quotedContent.source + transcription.source
  + '|' + transcription.source + quotedContent.source + ')'
  + /(?:(?:进|到|至|入|在)(?:文档|文本|笔记|记录|台账)(?:内|里|中)?)?[:：]/u.source, 'u')

function describesOrder(text: string, exclusions: readonly number[] = []) {
  const clauses = text.replace(/[ \t]+/gu, '').split(/[,;。!\n]+/u)
  if (boardContext.prerequisiteReview(clauses) || clauses.some(part => textTransfer.test(part))) return true
  if (clauses.some(part => /(?:先|提前|只|仅)(?:核算|报价|算|估算|核价)/u.test(part)
    && /整个?项目|全项目|全剧/u.test(part))) return true
  const message = clauses.filter((part) => {
    const note = boardContext.context(part)
    if (note === 'workflow' || note === 'finishing' || readyClause.test(part) || boardContext.otherEpisode.test(part)) return false
    const excluded = excludedEpisode(part.trim())
    if (excluded !== undefined && exclusions.includes(excluded)) return false
    const handover = part.replace(operatorParts.afterWork, '')
    return part === handover || !operatorParts.reviewOwner.test('成片' + handover)
  }).map(boardContext.imperative).join(',')
  if (boardContext.held(message) || /每(?:隔)?\d+集/u.test(message)) return true
  if (/(?:转述|原话|写的是|举例|例句|示例|示范|演示)/u.test(message)) return true
  if (message.split(',').some(part => /(?:让|叫|要求|嘱咐|安排)(?:我(?!看)|我们|他|她|别人|第三方)/u
    .test(boardContext.stage(part) === 'result' ? part.replace(/让我(?=瞧)/u, '') : part))) return true
  if (/(?:写|拟|起草|编辑|发)(?:1?[个份条]|出)?(?:通知|公告|文案|消息)|(?:改|调整|变更|排|定)(?:动|整|1?下)?(?:临时|原)?(?:排期|日程)/u.test(message)) return true
  if (/(?:生成|制作|提交|视频|出片|任务|订单)(?:结果|进度|费用)?(?:报告|报表)/u.test(message)) return true
  if (/(?:[个份篇段的]|生成|制作|提交|视频|出片|任务|订单)(?:操作|使用|实施)?(?:总结|指南|教学|方式|教程|说明|历史|示意|文档|步骤|方法|案例|过程|建议)/u.test(message)) return true
  return /(?:做|制作|出|生成|提交|拍|跑|下单)(?:完|完成|好|出来|成功|过)?了(?=[,;。.!?]|$)/u.test(message)
}

function sameProject(current: State, requested: number | undefined) {
  return !current.projectId || !requested || current.projectId === requested
}

function pendingPreview(text: string, round: string) {
  const [request, gate, extra] = text.replace(/[ \t]/gu, '').split(/[,;。!\n]+/u).filter(Boolean)
  if (extra || !request?.includes('预览') || !gate || !/^等我(?:确认|批准|同意)(?:了|后)?再(?:提交|生成|下单)$/u.test(gate)) return
  const episode = preparationEpisode(request)
  const choice = episode ? { episode, round } : preparedSelection(request, round)
  return choice && previewFocus(choice)
}

function previewFocus(input: NonNullable<State['prepared'] | State['board']>): State['previewRequest'] {
  if ('round' in input) {
    const points: z.infer<typeof boardEvidence>['objects']['points'] = [{ unit: 'episode', values: [input.episode], negative: false }]
    if (input.targets) {
      const [row, extra] = input.targets.slices
      if (extra || !row || row.exclude.length || row.unit !== 'pack' || row.include.length !== 1) return
      points.push({ unit: 'pack', values: row.include, negative: false })
    }
    return { points, counts: [] }
  }
  if (input.inquiry !== 'preview' || input.terms.choiceRound || input.objects.counts.length) return
  const [episode, pack, extra] = input.objects.points
  if (extra || episode?.unit !== 'episode' || episode.values.length !== 1 || episode.negative
    || pack && (pack.unit !== 'pack' || pack.negative || pack.edge || pack.values.length !== 1)) return
  return input.objects
}

function hasEstablishedScope(state: State) {
  return state.grant !== null || state.board?.mode === 'execute' || liveTerms(state) !== undefined
}

function retainsLiveScope(state: State, text: string, progress: boolean) {
  if (!state.human || !state.cwd || !state.messageId) return false
  if (state.interrupted) return !state.grant && !state.clarify && statusAside(text, true)
  if (state.grantId !== state.messageId || state.clarify || !hasEstablishedScope(state)) return false
  const clauses = text.split(/[,;。!\n]+/u).map(clause => clause.trim()).filter(Boolean)
  return progress || statusAside(text, true) || clauses.length > 0 && clauses.every(clause => finishingRole(clause))
}

function plainPauseSource(state: State) {
  if (!state.human || !state.cwd || !isAbsolute(state.cwd) || !state.messageId
    || state.grantId !== state.messageId || state.interrupted || state.clarify || state.excluded.length
    || state.scopeSourceId || state.startEpisode !== null || state.episodeCount !== null || state.retainBoundGrant) return
  const scope = liveTerms(state)
  const board = state.board
  const grant = state.grant
  const ceiling = state.projectCeilings?.at(-1)
  const limitKey = ceiling?.source === state.messageId
  if (scope && !scope.missing && Object.keys(scope).every(key => ['source', 'slices', 'missing', 'project'].includes(key)
    || limitKey && key === 'ceiling')) return state.messageId
  if (board?.mode === 'execute' && board.source === state.messageId && !board.terms.missing && !board.choice
    && !board.partialEpisode && !board.uniquePreview && !board.objects.counts.length
    && board.objects.points.every(point => !point.negative)
    && Object.keys(board.terms).every(key => key === 'missing' || key === 'project' || limitKey && key === 'ceiling')) return state.messageId
  if (!scope && !board && grant?.kind === 'episodes' && Object.keys(grant).every(key =>
    ['kind', 'first', 'last', 'pack', 'packOrderId'].includes(key))) return state.messageId
}

function hasSpendLimit(state: State) {
  const scope = liveTerms(state) ?? (state.board?.source === state.messageId ? state.board.terms : undefined)
  const grant = state.grant
  const amount = scope?.ceiling ?? (grant?.kind === 'episodes' ? grant.maxCents : undefined)
  const project = state.projectCeilings?.at(-1)
  return Boolean(scope?.batchCeiling || scope?.episodeCeiling
    || amount && !(project?.source === state.messageId && project.cents === amount)
    || grant?.kind === 'episodes' && (grant.currentEpisodeCap || grant.episodeBudgetCents))
}

function restartPausedScope(state: State, text: string, source: string): State | undefined {
  const anchor = state.pausedPlainSource
  if (!anchor || !state.interrupted || !state.human || !state.cwd || state.grant || state.clarify
    || /照旧|原计划|刚才|上次|之前|先前|原范围/u.test(text)) return
  const proof = operatorProof(text, source)
  const { boundary } = proof
  if (!boundary || boundary.priorRound || boundary.choiceRound || boundary.heldEpisodes?.length
    || !sameProject(state, boundary.project)
    || boundary.slices.some(row => row.exclude.length || row.unit !== 'episode' && row.unit !== 'pack')) return
  const parked = state.parkedEpisodes
  if (!parked?.length) return
  if (boundary.slices.some(row => parked.includes(row.episode))) {
    const stopped = state.parkedPack
    const [row, extra] = boundary.slices
    if (!stopped || stopped.source !== anchor || parked.length !== 1 || extra || row?.unit !== 'pack'
      || row.include.length !== 1 || row.include[0] === stopped.pack) return
  }
  const { pausedPlainSource: _paused, parkedEpisodes: _holds, parkedPack: _pack, ...held } = state
  return { ...held, messageId: source, grantId: source, projectId: boundary.project ?? state.projectId,
    boundary: { ...boundary, choiceRound: anchor }, evidence: proof.evidence, interrupted: false }
}

function shownChoice(action: string, source: string, focus: NonNullable<State['previewRequest']>) {
  const boundary = operatorProof(action, source).boundary
  if (!boundary) return isOrder('', action) && (focus === true ? {} : previewChoice(focus))
  const [row, extra] = boundary.slices
  if (boundary.missing || Object.keys(boundary).some(key => key !== 'slices' && key !== 'source' && key !== 'missing')) return
  if (!row || extra || row.exclude.length || row.unit !== 'episode' && (row.unit !== 'pack' || row.include.length !== 1)) return
  const pack = row.unit === 'pack' ? row.include[0] : undefined
  const prior = focus === true ? undefined : previewChoice(focus)
  if (focus !== true && (!prior || prior.episode !== row.episode
    || prior.pack !== undefined && pack !== undefined && prior.pack !== pack)) return
  const selected = pack ?? prior?.pack
  return { episode: row.episode, ...(selected === undefined ? {} : { pack: selected }) }
}

function previewChoice(focus: z.infer<typeof boardEvidence.shape.objects>): { episode: number; pack?: number } | undefined {
  const [episode, pack, extra] = focus.points
  const first = episode?.values[0]
  if (!episode || !first || extra || episode.unit !== 'episode' || episode.negative || episode.values.length !== 1
    || focus.counts.length || pack && (pack.unit !== 'pack' || pack.negative || pack.values.length !== 1 || pack.edge)) return
  const selected = pack?.values[0]
  return { episode: first, ...(selected === undefined ? {} : { pack: selected }) }
}

const scopeProjection = {
  key: 'jubianPaidVideoIntent', stateSchema, stateVersion: 107,
  onHistoryLoss: (state, initial): State => ({
    ...initial, cwd: state.cwd, human: true, interrupted: true,
    ...(state.paidScopeSeen || hasEstablishedScope(state) ? { paidScopeSeen: true } : {}),
    ...(state.pausedBudget || hasSpendLimit(state) ? { pausedBudget: true } : {}),
    ...(state.projectCeilings ? { projectCeilings: state.projectCeilings } : {}),
  }),
  init: (header, inherited) => ({ cwd: header.cwd ?? null, inherited, human: false, grant: null, projectId: null,
    excluded: [], messageId: null, grantId: null, clarify: false, startEpisode: null, episodeCount: null, scopeSourceId: null,
    serialPresentations: {}, candidateStageCalls: {}, retainBoundGrant: false }),
  apply(state, event): State {
    const seq = event.seq
    if (seq < state.inherited) return state
    const { singleCandidate: _singleCandidate, previewRequest, presentedPreviews, prepared: _prepared, boundary: _boundary,
      pausedPlainSource: _pausedPlainSource, pausedBudget: budgetHold, projectRedirect: _projectRedirect,
      evidence: _evidence, board: _board, parkedEpisodes: _parkedEpisodes, parkedPack: _parkedPack, ...reset } = state
    if (event.type === 'working-directory/change') return { ...reset, cwd: event.data.cwd, human: false, grant: null, interrupted: false,
      projectId: null, excluded: [], messageId: null, grantId: null, clarify: false,
      startEpisode: null, episodeCount: null, scopeSourceId: null, serialPresentations: {}, candidateStageCalls: {},
      retainBoundGrant: false }
    if (state.grant?.kind === 'episodes' && state.grant.serialDelivery === 'candidate') {
      const next = candidateStageEvent(state, event, state.grant.first, state.grant.last)
      if (next !== state) return next
    }
    if (state.grant?.kind === 'episodes' && state.grant.serialDelivery === true) {
      const presented = presentedEvent.safeParse(event)
      if (presented.success) {
        const { first, last } = state.grant
        const records = presented.data.data.files.flatMap(({ path: file }) => {
          const episode = Number(/^第(\d+)集\.mp4$/iu.exec(basename(file))?.[1])
          return episode >= first && episode <= last && basename(dirname(file)) === '01_可交付视频'
            ? [[String(episode), { file, seq }] as const] : []
        })
        return records.length === 0 ? state
          : { ...state, serialPresentations: { ...state.serialPresentations, ...Object.fromEntries(records) } }
      }
    }
    if (event.type === presentedEventType && state.cwd) {
      if (previewRequest && state.messageId && !state.interrupted) {
        const shown = presentedEvent.safeParse(event)
        const folder = join(state.cwd, 'video_tasks')
        const paths = shown.success ? shown.data.data.files.map(file => file.path).filter(file =>
          isAbsolute(file) && preparedPreviewName.test(basename(file))
          && relative(folder, dirname(file)) === '') : []
        if (paths.length) return { ...state, presentedPreviews: [...new Set([...(presentedPreviews ?? []), ...paths])].slice(0, 2) }
      }
      const episode = activeSingleEpisode(state)
      const presented = episode ? presentedEvent.safeParse(event) : undefined
      if (episode && presented?.success && presentedFinalEpisode(presented.data.data.files, state.cwd, episode)) {
        return { ...reset, grant: null, grantId: null, clarify: false, interrupted: true }
      }
    }
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') return voiceReceipt(state, event)
    const blocks = event.data.content
    const [firstText, extra] = blocks.filter(block => block.type === 'text')
    const native = blocks.length === 1 && !('principal' in event.data.source)
    const annotated = firstText && firstText.text.includes('@') && /\.wav/iu.test(firstText.text)
    const note = annotated && native && voiceNote.exec(firstText.text.trim())
    const voiceOrder = note && episodeOrder(productionInstruction(String(note[1])))
    if (annotated && (!voiceOrder || voiceOrder.first !== voiceOrder.last)) {
      return { ...reset, human: true, grant: null, clarify: false, interrupted: true, messageId: event.data.id }
    }
    const part = note ? { text: String(note[1]) } : firstText
    const original = !extra && part ? bindCollectiveCards(productionInstruction(part.text)) : ''
    if (original === undefined) {
      return { ...reset, human: true, grant: null, grantId: null, clarify: false, interrupted: true, messageId: event.data.id }
    }
    const text = native && !note ? trialSubject(original) ?? boardContext.directedText(original) : original
    const pause = native && !note ? boardContext.pausedScope(text) : undefined
    const assetPreparation = native && !note && preparesAssetsOnly(text)
    const upscaleOnly = native && !note && existingVideoUpscaleOnly(original)
    if (native && !note && !pause && !upscaleOnly) {
      const progress = progressAside(original)
      if (progress && !hasEstablishedScope(state)) {
        return previewRequest
          ? { ...state, messageId: event.data.id, previewRequest: undefined, presentedPreviews: undefined }
          : state
      }
      if (retainsLiveScope(state, text, progress)) return state
    }
    if (upscaleOnly) {
      return { ...reset, human: true, grant: null, grantId: null, clarify: false, clarifyCount: null, messageId: event.data.id,
        interrupted: state.interrupted || hasEstablishedScope(state), ...(budgetHold ? { pausedBudget: true } : {}),
        scopeNote: { source: event.data.id, kind: 'upscale_only' } }
    }
    if (budgetHold) {
      const source = event.data.id
      return { ...reset, human: true, messageId: source, grantId: null, grant: null, clarify: false,
        interrupted: true, pausedBudget: budgetHold, evidence: { ...operatorProof(text, source).evidence, missing: ['settings'] } }
    }
    if (assetPreparation && (state.interrupted || !hasEstablishedScope(state))) {
      return { ...reset, human: true, grant: null, grantId: null, clarify: false, interrupted: state.interrupted, messageId: event.data.id,
        scopeNote: { source: event.data.id, kind: 'preparation_only' } }
    }
    if (native && !note && !pause && state.human && state.interrupted && !state.grant && !state.clarify
      && (statusAside(text) || boardContext.continuationReference(text))) return state
    if (previewRequest) state = { ...state, previewRequest: undefined }
    const isolated = native && !note && boardContext.isolatedEpisode(text)
    const production = productionBrief(text)
    const instruction = production ? text.replace(/原话是(?=“[^”]*”)/gu, '').replace(deliverySequence, '交付') : text
    if (isolated && isolated.inspection && !state.interrupted && !state.grant && !state.board && !liveTerms(state)
      && !state.scopeSourceId && !state.startEpisode && !state.episodeCount && !state.excluded.length && !state.retainBoundGrant) {
      return { ...reset, human: true, grant: null, clarify: false, clarifyCount: null, messageId: event.data.id, grantId: null }
    }
    const assignments = native && !note && !production && splitAssignments(text)
    const purpose = native && !note && (previewRequest || text.includes('预览')) ? boardContext.previewTurn(text) : undefined
    const previous = liveTerms(state)
    const unbound = native && !note && !state.excluded.length && !state.scopeSourceId && !state.grant
      && !state.retainBoundGrant && !state.startEpisode && !state.episodeCount && !previous && state.board?.mode !== 'execute'
    const canBind = unbound && !state.interrupted
    const previewAction = unbound && !state.clarify && previewRequest && purpose && purpose !== 'view'
      && (!state.interrupted || purpose.approved) ? purpose.action : undefined
    if (state.interrupted && previewRequest && !previewAction) {
      return { ...reset, human: true, grant: null, grantId: null, clarify: false, messageId: event.data.id }
    }
    const prior = state.grant
    const simple = prior?.kind === 'episodes' && !prior.serialDelivery && !prior.model && !prior.frozen
      && !prior.projectName && !prior.boundProjectRequired && !prior.directory && !prior.episodeBudgetCents && !prior.maxCents
      && !prior.ordinal && !prior.missingOnly && !prior.voice && !state.clarify
    const activeRange = native && !note && !pause && !previewRequest && simple && prior.first < prior.last
      && prior.pack === null && !prior.only && !prior.actionOnly && !prior.priorRound && !prior.packOrderId
      && state.human && state.grantId && state.grantId === state.messageId
      && state.cwd && isAbsolute(state.cwd) && !state.interrupted && !state.excluded.length && !state.scopeSourceId && !state.startEpisode
      && !state.episodeCount && !state.retainBoundGrant && !state.prepared && !state.board && !previous
      ? { grant: prior, source: state.grantId } : undefined
    if (activeRange && (preservesVideoIntent(text, activeRange.grant) || statusAside(text) || rangeReadbackQuestion(text)
      || /继续|接着|接下去/u.test(text) && boardContext.continuation(text, clause => intentFeedback.test(clause)))) return state
    const activeEpisode = native && !note && !pause && !previewRequest ? activeSingleEpisode(state) : undefined
    if (activeEpisode) {
      if (statusAside(text) || boardContext.continuation(text, clause => intentFeedback.test(clause))) return state
      if (prior && state.grantId && supplementsVideoWorkflow(text)) {
        return { ...reset, human: true, grant: null, grantId: null, clarify: false, clarifyCount: null,
          interrupted: true, messageId: event.data.id, evidence: {
            ...operatorProof(text, event.data.id).evidence, missing: ['current_scope'], prior_round: state.grantId,
            pending_episode: activeEpisode,
          } }
      }
    }
    const withdrawal = native && !note && prior?.kind === 'episodes' ? excludedEpisode(text) : undefined
    const exclusions = production?.excluded ?? (withdrawal === undefined ? [] : [withdrawal])
    const hdOrder = canBind && !pause && !previewAction && !assignments && !state.board && !state.prepared && !state.clarify
      && original.includes('高清') ? postProductionOrder(original, event.data.id) : undefined
    const described = describesOrder(previewAction ?? (assignments ? assignments.active : hdOrder?.production ?? instruction), exclusions)
      || (assignments || hdOrder) && boardContext.prerequisiteReview(text.split(/[,;。!\n]+/u))
    if (described && !pause) {
      const review = canBind && !state.clarify && !state.prepared && !state.board && pendingPreview(text, event.data.id)
      if (review) return { ...reset, human: true, grantId: null, grant: null, clarify: false, interrupted: true,
        messageId: event.data.id, previewRequest: review }
      const counted = native && !state.grant && !state.board && !state.interrupted && !state.scopeSourceId
        && !state.excluded.length && !state.prepared && !liveTerms(state) && text.includes('校验通过就') && episodeBatch(text)
      if (counted) return { ...reset, human: true, grantId: event.data.id, messageId: event.data.id,
        grant: null, clarify: counted.limit, clarifyCount: counted.count, interrupted: false }
      const proposal = native && !state.interrupted && !state.grant && !state.board && !state.excluded.length
        && !state.scopeSourceId && !liveTerms(state) && assetCardProposal(text)
      if (proposal) return { ...reset, human: true, grantId: event.data.id, grant: null, clarify: proposal, clarifyCount: null,
        startEpisode: null, episodeCount: null, interrupted: false, messageId: event.data.id }
      return { ...reset, human: true, grant: null, clarify: false, interrupted: true, messageId: event.data.id }
    }
    const episode = native && preparationEpisode(text)
    const preparation = native && (episode ? { episode, round: event.data.id } : preparedSelection(text, event.data.id))
    const previousBoard = state.board?.mode === 'execute' ? state.board : undefined
    const lastTerms: Partial<z.infer<typeof operatorBoundary>> | undefined = previousBoard?.terms ?? previous
    const simpleOrder = simple && prior.first === prior.last && !prior.only && !prior.priorRound
      && (prior.pack === null || typeof prior.pack === 'number')
    const unbounded = lastTerms && !lastTerms.ceiling && !lastTerms.batchCeiling && !lastTerms.episodeCeiling
      && !lastTerms.missing && !lastTerms.modelId && !lastTerms.resolution && !lastTerms.selectedModel
      && !lastTerms.orientation && !lastTerms.title
      && !lastTerms.priorRound && !previous?.heldEpisodes?.length && !previous?.slices.some(row => row.exclude.length > 0)
      && !previousBoard?.partialEpisode && !previousBoard?.objects.points.some(point => point.negative)
    const independent = (simpleOrder || unbounded) && state.grantId ? state.grantId : undefined
    const canReselect = independent && native && !note && !state.interrupted && !state.excluded.length && !state.scopeSourceId
      && !state.startEpisode && !state.episodeCount && !state.retainBoundGrant && !state.clarify
      && !previousBoard?.choice && !lastTerms?.choiceRound && !lastTerms?.inventoryCount
    const parts = text.replace(/[ \t]+/gu, '').split(/[,;。!\n]/u)
    if (pause) {
      const pausedBudget = hasSpendLimit(state)
      const pausedPlainSource = !pausedBudget && pause.episode === undefined ? plainPauseSource(state) : undefined
      const selection = canBind && (state.board?.mode === 'select'
        ? state.board.objects.points.filter(group => group.unit === 'episode').flatMap(group => group.values)
        : state.prepared && (state.prepared.targets?.slices.map(row => row.episode) ?? [state.prepared.episode]))
      const active = selection || (simple && prior.last - prior.first < 500
        ? prior.only ?? Array.from({ length: prior.last - prior.first + 1 }, (_, index) => prior.first + index)
        : canReselect && (previous?.slices.map(row => row.episode)
          ?? previousBoard?.objects.points.filter(group => group.unit === 'episode').flatMap(group => group.values)))
      const blocked = active || (canBind && pause.episode ? [pause.episode] : undefined)
      const parkedEpisodes = blocked && blocked.length && !state.excluded.length && !state.scopeSourceId
        && !state.retainBoundGrant && !state.interrupted && !state.startEpisode && !state.episodeCount
        ? [...new Set(pause.episode ? [...blocked, pause.episode] : blocked)] : state.parkedEpisodes
      const parkedPack = simpleOrder && canReselect && independent && state.messageId && typeof prior.pack === 'number'
        && !pause.episode && !/全部|都|所有|整集/u.test(text)
        ? { pack: prior.pack, source: independent, selection: state.messageId } : undefined
      return { ...reset, human: true, messageId: event.data.id, grantId: null, grant: null,
        interrupted: true, clarify: false, clarifyCount: null, ...(parkedEpisodes ? { parkedEpisodes, parkedPack } : {}),
        ...(pausedPlainSource ? { pausedPlainSource } : {}), ...(pausedBudget ? { pausedBudget: true } : {}) }
    }
    const renewed = native && !note && restartPausedScope(state, text, event.data.id)
    if (renewed) return renewed
    if (native && !note && boardContext.shownPreview.test(original.replace(/[ \t]+/gu, ''))) {
      const source = event.data.id
      const action = boardContext.shownPreviewAction(text.replace(/[ \t]+/gu, ''))
      const next = { ...reset, human: true, messageId: source, grantId: null, grant: null, clarify: false as const }
      if (!action) return next
      const choice = previewRequest && shownChoice(action, source, previewRequest)
      const [path, extraPath] = presentedPreviews ?? []
      if (!state.interrupted && unbound && state.messageId && path && !extraPath && choice) {
        return { ...next, grantId: source, grant: { kind: 'prepared', round: state.messageId, unique: true, presented: { path, ...choice } } }
      }
      const evidence = operatorProof(action, source).evidence
      return { ...next, evidence: { ...evidence, missing: ['preview_presentation'] } }
    }
    if ((canBind || previewAction) && !state.clarify && (previewRequest || !state.prepared && !state.board)) {
      if (purpose === 'view' && !previewRequest) return { ...reset, human: true, messageId: event.data.id, grantId: null, grant: null,
        previewRequest: true, clarify: false, evidence: { ...operatorProof(text, event.data.id).evidence, missing: ['preparation_only'] } }
      if (previewAction && previewRequest && state.messageId) {
        const source = event.data.id
        const next = { ...reset, human: true, messageId: source, grantId: source, interrupted: false, clarify: false as const }
        if (previewRequest === true) return { ...next, grant: { kind: 'prepared', round: state.messageId, unique: true } }
        return { ...next, grant: null, board: { source, mode: 'execute', objects: previewRequest, uniquePreview: true,
          terms: { missing: false, priorRound: state.messageId } } }
      }
      if (previewRequest && statusAside(text)) {
        return { ...reset, human: true, messageId: event.data.id, grantId: null, grant: null, clarify: false }
      }
    }
    const annotatedTarget = reconciledOrder(text, part?.text ?? '', event.data.id, state.messageId, !!assignments || !!production)
    if (annotatedTarget !== undefined) {
      const board = annotatedTarget && !assignments && !production && (canBind || canReselect) && !filteredProposal(text)
        && sameProject(state, annotatedTarget.terms.project)
        ? annotatedTarget : undefined
      if (board && canReselect) board.terms.choiceRound = independent
      return { ...reset, human: true, grant: null, messageId: event.data.id, grantId: board ? event.data.id : null,
        clarify: false, clarifyCount: null, interrupted: !board,
        ...(board ? { board, projectId: board.terms.project ?? state.projectId } : {}) }
    }
    const parkedEpisodes = state.interrupted && native && !note && !prior && !previous && !state.excluded.length
      ? state.parkedEpisodes : undefined
    if (assignments && !(parkedEpisodes && assignments.remaining)) {
      const cutting = simple && prior.pack === null && !prior.priorRound && !state.interrupted
        && !state.excluded.length && !state.scopeSourceId && !state.retainBoundGrant && !state.startEpisode && !state.episodeCount
      const request = (canBind || canReselect || cutting) && assignedOrder(assignments, event.data.id, state.messageId)
      const board = request && sameProject(state, request.terms.project) ? request : undefined
      if (board && !canBind) {
        const targets = board.objects.points.filter(group => group.unit === 'episode' && !group.negative)
        const continuation = /继续|接着|仍然|照旧|原来|先前|上次/u.test(assignments.active)
        if (!state.grantId || (!canReselect || continuation)
          && !(cutting && targets.every(group => group.values.every(episode => selectedEpisode(prior, episode))))) {
          return { ...reset, human: true, grant: null, clarify: false, interrupted: true, messageId: event.data.id }
        }
        board.terms.choiceRound = state.grantId
      }
      return { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, grant: null,
        clarify: false, clarifyCount: null, interrupted: !board,
        ...(board ? { board, projectId: board.terms.project ?? state.projectId } : {}) }
    }
    if (isolated && !isolated.inspection) {
      const single = simpleOrder && prior.first === isolated.episode
        || previous?.slices.length === 1 && previous.slices[0]?.episode === isolated.episode
        || previousBoard?.objects.points.some(group => group.unit === 'episode')
          && previousBoard.objects.points.every(group => group.unit !== 'episode'
            || group.values.length === 1 && group.values[0] === isolated.episode)
      if (canBind || canReselect && single) {
        return { ...reset, parkedEpisodes: [isolated.episode], human: true, grant: null, clarify: false, clarifyCount: null,
          interrupted: true, messageId: event.data.id, grantId: null }
      }
    }
    if (parkedEpisodes) {
      const parked = new Set(parkedEpisodes)
      if (preparation && !parked.has(preparation.episode)
        && !('targets' in preparation && preparation.targets?.slices.some(row => parked.has(row.episode)))) {
        return { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, prepared: preparation,
          interrupted: false, evidence: { ...operatorProof(text, event.data.id).evidence, missing: ['preparation_only'] } }
      }
      const fresh = text.replace(/^(?:现在|请)?重新开始[,;。!\n]\s*/u, '')
        .replace(/^范围(?:仍然|依旧)是(?=第?\d+集)/u, '范围是')
      const order = filteredProposal(fresh) ? undefined : assignments
        ? assignedOrder(assignments, event.data.id, null) : boardRequest(fresh, event.data.id, { round: null })
      const targets = order?.objects.points.filter(group => group.unit === 'episode' && !group.negative)
      const stopped = state.parkedPack
      const resumed = /继续|恢复|照旧|原计划|刚才|上次|先前|原范围/u.test(fresh)
      if (stopped && !resumed && order?.mode === 'execute' && !order.choice && !order.terms.priorRound
        && ![stopped.source, stopped.selection, state.messageId].includes(event.data.id)) {
        const next = command(fresh)
        const pack = order.objects.points.find(point => point.unit === 'pack' && !point.negative)
        if (next?.kind === 'episodes' && next.first === parkedEpisodes[0] && next.last === next.first
          && typeof next.pack === 'number' && next.pack !== stopped.pack && pack?.values.includes(next.pack)) {
          return { ...reset, human: true, grant: next, messageId: event.data.id, grantId: event.data.id,
            clarify: false, clarifyCount: null, interrupted: false }
        }
      }
      if (!order || order.mode !== 'execute' || order.choice && order.choice.source !== order.source
        || order.terms.priorRound || !targets?.length || targets.some(target => target.values.some(value => parked.has(value)))
        || order.choice?.objects.points.some(group => group.unit === 'episode' && group.values.some(value => parked.has(value)))
        || resumed
        || !sameProject(state, order.terms.project)) {
        return { ...state, messageId: event.data.id }
      }
      return { ...reset, board: order, human: true, grant: null, messageId: event.data.id, grantId: event.data.id,
        projectId: order.terms.project ?? state.projectId, clarify: false, clarifyCount: null, interrupted: false }
    }
    const revision = boardContext.revisionScope(String(parts[0]))
    if (parts.some((part, index) => !(index === 0 && revision)
      && (/作废|撤销|撤回/u.test(part) || /^(?:不要|别|禁止)(?:再)?(?:生成|出片|制作|拍摄)(?:视频)?$/u.test(part)))) {
      return { ...reset, human: true, messageId: event.data.id, grant: null, clarify: false, interrupted: true }
    }
    if (revision) {
      const tail = text.slice(text.search(/[,;。!\n]/u) + 1)
      const narrowing = /^(?:改|换)[成为](?:仅|只)(?:做|拍)(?=\d+集[,;。!\n])/u
      const bare = revision === 'series' && narrowing.test(tail)
      const fresh = bare ? tail.replace(narrowing, '') : tail
      const order = (canBind || canReselect) && parts.length > 1
        && boardRequest(fresh, event.data.id, { round: null, independent })
      const points = order && order.mode === 'execute' && !order.choice && !order.terms.priorRound ? order.objects.points : []
      const episodes = points.filter(point => point.unit === 'episode' && !point.negative)
      const board = order && episodes.length === 1 && episodes[0]?.values.length === 1 && !(bare && /两\s*集/u.test(part?.text ?? ''))
        && (revision !== 'episode' || points.some(point => point.unit !== 'episode' && !point.negative))
        && (revision !== 'batch' || reduceBatch(order, state.messageId, state.board, state.prepared))
        && sameProject(state, order.terms.project) ? order : undefined
      if (board && revision === 'episode') board.partialEpisode = true
      if (board && bare) board.checkQuantity = true
      return { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, grant: null, clarify: false,
        clarifyCount: null, interrupted: !board, ...(board ? { board, projectId: board.terms.project ?? state.projectId } : {}) }
    }
    const brief = production ?? (!extra && part ? handoverOrder(part.text) ?? episodeDelivery(part.text) : undefined)
    const operands = boardContext.subjectOnly(text, !!brief)
    const declared = operands !== text
    const reviewing = canReselect && /^(?:改|换)(?:成|为)?只?(?:选|圈|挑)/u.test(operands)
    const mention = (canBind || reviewing) && (!preparation || declared || reviewing)
      && boardMention(operands, event.data.id, reviewing ? { round: null }
        : { round: state.messageId, board: state.board, prepared: state.prepared })
    if (mention === 'conflict') return { ...reset, human: true, messageId: event.data.id, projectId: state.projectId,
      grant: null, clarify: false, interrupted: false }
    if (mention) return { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, grant: null,
      clarify: false, clarifyCount: null, interrupted: false, projectId: state.projectId, board: mention,
      previewRequest: canBind ? previewFocus(mention) : undefined,
      evidence: { ...operatorProof(text, event.data.id).evidence, missing: ['preparation_only'] } }
    const withheld = parts.some((clause) => {
      if (!boardContext.disposition.test(clause) || operatorParts.detachedHold.test(clause)) return false
      const role = boardContext.context(clause)
      if (role === 'others' || role === 'workflow') return false
      const existing = operatorParts.groupsOf(clause, true)?.groups
      return !existing?.length || !existing.every(group => group.negative && group.unit === 'episode')
    })
    const directed = !brief && parts.some(clause => /[横竖]屏/u.test(clause))
    const fillOnly = parts.some(boardContext.inventory)
    const running = state.board?.mode === 'execute' && state.board.source === state.messageId ? state.board.terms : undefined
    const protectedOrder = running && (running.batchCeiling || running.ceiling || running.episodeCeiling || running.missing)
    if (withheld || directed || declared || fillOnly && !protectedOrder) {
      const direct = canBind && fillOnly && !withheld && !directed && !declared && !state.board && !state.prepared
        ? operatorProof(text, event.data.id) : undefined
      if (direct?.boundary?.missing && sameProject(state, direct.boundary.project)) {
        return { ...reset, ...direct, human: true, messageId: event.data.id, grantId: event.data.id, grant: null, clarify: false,
          clarifyCount: null, interrupted: false, projectId: direct.boundary.project ?? state.projectId }
      }
      const request = canBind && boardRequest(operands, event.data.id, {
        round: state.messageId, board: state.board, prepared: state.prepared,
      })
      const board = request && request.mode === 'execute' && (!withheld || request.objects.points.some(point => point.negative))
        && (!directed || request.terms.orientation) && (!fillOnly || request.terms.missing)
        && sameProject(state, request.terms.project) ? request : undefined
      return { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, grant: null, clarify: false,
        clarifyCount: null, interrupted: !board, ...(board ? { board, projectId: board.terms.project ?? state.projectId } : {}) }
    }
    if (parts.some(clause => !operatorParts.detachedHold.test(clause)
      && !boardContext.peripheral(clause) && boardContext.referent(clause))) {
      const board = canBind
        && boardRequest(text, event.data.id, { round: state.messageId, board: state.board, prepared: state.prepared })
      if (!board || !board.choice || board.choice.source !== state.messageId
        || !sameProject(state, board.terms.project)) {
        return { ...reset, human: true, messageId: event.data.id, grant: null, interrupted: true, clarify: false }
      }
      const evidence = operatorProof(text, event.data.id, state.prepared).evidence
      const prepared = state.prepared
      const related = prepared?.targets && proposalRelation(text, event.data.id, prepared, state.messageId)
      if (related && !board.terms.missing && (related.choiceRound ?? related.priorRound) === board.choice.source
        && related.priorRound === board.terms.priorRound
        && JSON.stringify(related.slices) === JSON.stringify(prepared.targets?.slices)) {
        return { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, grant: null, clarify: false,
          clarifyCount: null, interrupted: false, projectId: board.terms.project ?? state.projectId,
          boundary: { ...related, ...board.terms }, evidence }
      }
      return { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, grant: null, clarify: false,
        clarifyCount: null, interrupted: false, projectId: board.terms.project ?? state.projectId, board, evidence }
    }
    const newSelection = preparation && 'choiceOnly' in preparation && preparation.choiceOnly
    if (preparation && (!newSelection || !(previous || state.grant || state.interrupted || state.excluded.length
      || state.scopeSourceId || state.retainBoundGrant || state.episodeCount))) return {
      ...reset, messageId: event.data.id, grantId: event.data.id,
      human: true, grant: null, clarify: false, clarifyCount: null, interrupted: !!state.grant || state.interrupted,
      startEpisode: null, episodeCount: null, scopeSourceId: null, retainBoundGrant: false,
      previewRequest: canBind && text.includes('预览') && !newSelection ? previewFocus(preparation) : undefined,
      prepared: preparation, evidence: { ...operatorProof(text, event.data.id).evidence, missing: ['preparation_only'] } }
    if (blocks.length === 1 && (preservesVideoIntent(text, actionState(state).grant)
      || statusAside(text) && (state.grant || previous || state.prepared || state.board || state.evidence?.pending_episode))) return state
    const withdrawn = native && !note && !state.interrupted && !prior && state.grantId && excludedEpisode(text)
    if (withdrawn && (previous || previousBoard)) {
      const excluded = [...new Set([...state.excluded, withdrawn])]
      const update = { ...reset, human: true, messageId: event.data.id, grant: null, clarify: false, excluded }
      if (previousBoard?.source === state.messageId && !previousBoard.choice && !previousBoard.objects.counts.length) {
        const before = previousBoard.objects.points
        const remaining = before.some(point => point.unit === 'episode' && !point.negative
          && point.values.some(episode => !excluded.includes(episode)))
        if (remaining && before.some(point => point.unit === 'episode' && !point.negative && point.values.includes(withdrawn))) {
          const points = [...before, { unit: 'episode' as const, negative: true, values: [withdrawn] }]
          const terms = { ...previousBoard.terms, choiceRound: previousBoard.terms.choiceRound ?? previousBoard.source }
          return { ...update, grantId: event.data.id, board: { ...previousBoard, source: event.data.id, terms,
            objects: { points, counts: [] }, spendingRound: previousBoard.spendingRound ?? previousBoard.source } }
        }
      }
      if (previous && !previous.inventoryCount && previous.slices.some(row => row.episode === withdrawn)) {
        const slices = previous.slices.filter(row => row.episode !== withdrawn)
        if (slices.length) return { ...update, boundary: { ...previous, slices, source: event.data.id } }
      }
      return { ...update, interrupted: true }
    }
    if (state.board && protectedOrder && !state.grant && !state.interrupted) {
      const next = native && !note && !state.excluded.length && nextBoardOrder(state.board, text, event.data.id)
      const updated = { ...reset, human: true, messageId: event.data.id, grantId: event.data.id, clarify: false }
      if (!next || !sameProject(state, next.terms.project)) {
        return { ...updated, interrupted: true }
      }
      return { ...updated, board: next, evidence: operatorProof(text, event.data.id).evidence }
    }
    if (blocks.length === 1 && !('principal' in event.data.source) && !state.interrupted && !state.excluded.length
      && previous && !state.grant) {
      const changed = revisePack(previous, text, event.data.id)
      if (changed) return { ...state, boundary: changed, messageId: event.data.id }
    }
    const live = state.grant
    if (blocks.length === 1 && !('principal' in event.data.source) && !state.interrupted && !state.excluded.length
      && !state.clarify && live?.kind === 'episodes' && typeof live.pack === 'number' && live.first === live.last
      && !live.serialDelivery && !live.frozen && !live.ordinal && !live.only && !live.boundProjectRequired) {
      const pack = replacementPack(live.first, live.pack, text)
      if (pack) return { ...state, messageId: event.data.id, grant: { ...live, pack, packOrderId: event.data.id } }
    }
    if (blocks.length === 1 && state.grant?.kind === 'episodes' && state.grant.packOrderId
      && typeof state.grant.pack === 'number' && /^(?:再)?重试1次[。.!]?$/u.test(text)) return state
    const resume = blocks.length === 1 ? continuationEpisode(text) : undefined
    if (resume !== undefined && state.grant?.kind === 'episodes' && selectedEpisode(state.grant, resume)) {
      return { ...state, messageId: event.data.id, grant: { ...state.grant, only: [resume] } }
    }
    if (/^(?:那(?:就|你)|就)\s*提交(?:吧|啊|呀|了吧)?[。.!！]?$/u.test(text) && state.grant !== null) {
      return { ...state, messageId: event.data.id, retainBoundGrant: true }
    }
    const question = text.lastIndexOf('?')
    const exclusion = excludedEpisode(question >= 0 && preservesVideoIntent(text.slice(0, question), state.grant)
      ? text.slice(question + 1).trim() : text)
    if (exclusion) return { ...state, excluded: [...new Set([...state.excluded, exclusion])],
      human: true, messageId: event.data.id,
      clarify: typeof state.clarify === 'object' && state.clarify.shot ? state.clarify : false,
      startEpisode: null, episodeCount: null }
    const count = countInstruction(text, state)
    if (count && 'limited' in count) return { ...state, grant: count.limited, messageId: event.data.id }
    if (count) return { ...state, ...count, human: true, messageId: event.data.id, interrupted: false,
      grantId: event.data.id, clarify: false, serialPresentations: {}, candidateStageCalls: {}, retainBoundGrant: false }
    const clauses = text.split(/[,，。.!！\n]/u).map(s => s.trim()).filter(Boolean)
    const outputClause = /^(?:跑完|完成|生成)(?:之后|以后|后)?你?(?:把|将)?(?:视频|成片)下载(?:下来)?(?:放进|放到|保存到)?.*$/u
    const ready = !state.prepared?.targets && state.board?.mode !== 'select' && state.messageId
      && clauses.some(s => readyClause.test(s)) && clauses.every(s =>
      readyClause.test(s) || /^不改\d+[pP]?就用\d+[pP]?$/u.test(s) || (outputClause.test(s) && !/提交|下单|付款|付费|[?？]/u.test(s)))
      ? { kind: 'prepared' as const, round: state.messageId } : undefined
    const order = text.replace(/^(?:(?:请|麻烦)你?\s*)?(?:(?:现在|直接|帮我)\s*)?(?:把|将)?(?:刚刚?|已经?)?/u, '')
    const counted = /^(?:(?:改|修改|修|准备|选|预览)好的[这那]?|[这那])\s*(\d+)\s*张(?:分镜卡|卡片?)(?:1起|都|全部)?(?:提交(?:生成)?(?:视频|成片)?|生成(?:视频|成片))吧?[。.!！]?$/u
      .exec(order)
    const batch = blocks.length === 1 && part ? namedBatch(part.text.normalize('NFKC').trim()) ?? episodeBatch(text) : undefined
    const quantity = Number(counted?.[1])
    const countToReview = batch?.count ?? (quantity > 0 && Number.isSafeInteger(quantity) ? quantity : null)
    const interval = blocks.length === 1 ? packIntervalOrder(text) : undefined
    const whole = blocks.length === 1 && /^(?:请|帮我)?(?:直接)?(?:生成|提交|制作)\s*第\s*(\d+)\s*集(?:的)?(?:整集|全部分包|所有分包|全部视频包)[。.!]?$/u.exec(text)
    const wholeOrder = whole ? episodeOrder('生成第' + String(whole[1]) + '集') : undefined
    const known = ready ?? brief?.grant ?? interval ?? wholeOrder ?? command(text) ?? naturalEpisodeOrder(text)
    const request = !known && blocks.length === 1
      ? dispatchOrder(text, prior?.kind === 'episodes' ? prior.first : undefined) ?? boundedPackOrder(text) : undefined
    if (request?.review) {
      return { ...state, messageId: event.data.id, human: true, grantId: event.data.id, grant: null, clarifyCount: null,
        clarify: prior ? false : request.review, interrupted: !!prior, startEpisode: null, episodeCount: null }
    }
    if (request?.switchPack) {
      if (prior?.kind !== 'episodes' || typeof prior.pack !== 'number' || prior.first !== prior.last
        || prior.first !== request.selection.first || prior.serialDelivery || prior.only || prior.boundProjectRequired) {
        return { ...state, human: true, messageId: event.data.id, grant: null, interrupted: true, clarify: false }
      }
      const { frozen, ordinal: _ordinal, ...selection } = prior
      return { ...state, messageId: event.data.id, projectId: frozen?.scriptId ?? state.projectId, clarify: false,
        grant: { ...selection, pack: request.selection.pack, packOrderId: event.data.id } }
    }
    const structured = request && { ...request.selection, packOrderId: event.data.id,
      ...(/第\s*\d+\s*(?:个\s*分镜|分镜卡)/u.test(text) ? { ordinal: true } : {}),
      ...(request.model ? { model: request.model } : {}),
      ...(request.maxCents ? { maxCents: request.maxCents } : {}),
      ...(request.episodeBudgetCents ? { currentEpisodeCap: true as const, episodeBudgetCents: request.episodeBudgetCents } : {}),
      ...(request.frozen ? { frozen: { ...request.frozen, requestId: event.data.id } } : {}) }
    const scope: Grant | null = note && voiceOrder ? { ...voiceOrder, kind: 'episodes', packOrderId: event.data.id,
      voice: { name: String(note[3]), file: fileIdentity(String(note[2])) } } : known ?? structured ?? null
    const shots = scope?.kind === 'episodes' && !scope.ordinal
      && /第\s*\d+\s*(?:个\s*)?(?:分镜|镜头?)(?!卡)/u.test(text)
      && (typeof scope.pack === 'number' ? [scope.pack] : scope.pack?.only)
    const shot = shots && { kind: 'episodes' as const, first: scope.first, last: scope.last, pack: null, shot: shots }
    const quoted = blocks.length === 1 && /^「([^「」]+)」$/u.exec(text)
    const proposal = quoted && packIntervalOrder(String(quoted[1]))
    if (proposal && state.projectId === null && !state.excluded.length && !state.scopeSourceId && !state.retainBoundGrant
      && (!prior || prior.kind === 'episodes' && prior.first === proposal.first && prior.last === proposal.last
        && !prior.model && !prior.episodeBudgetCents && !prior.maxCents && !prior.serialDelivery && !prior.boundProjectRequired
        && !prior.directory && !prior.only)) {
      return { ...state, human: true, messageId: event.data.id, grantId: event.data.id, grant: null, interrupted: false,
        clarify: proposal, clarifyCount: proposal.pack.last - proposal.pack.first + 1, startEpisode: null, episodeCount: null }
    }
    // “先跑26p2” can start a distinct pack after a standalone episode. Keep all scoped continuations restricted.
    const newPack = scope?.kind === 'episodes' && scope.pack !== null && prior?.kind === 'episodes'
      && prior.first === prior.last && prior.pack === null && !prior.only && !prior.boundProjectRequired && !prior.maxCents && !prior.voice
      && state.projectId === null && state.scopeSourceId === null && !state.excluded.length && !state.retainBoundGrant
    if (!brief && prior?.kind === 'episodes' && scope?.kind === 'episodes' && !scope.projectName
      && (/只|仅|继续|接着/u.test(text) || !newPack && /先/u.test(text) || scope.first >= prior.first && scope.last <= prior.last)) {
      // A narrower selection keeps the original project, exclusions, model, ceiling and delivery gates.
      const only = scope.only?.filter(episode => selectedEpisode(prior, episode)) ?? prior.only
      const contained = includesSelection(prior.pack, scope.pack)
        && (prior.pack === null || scope.pack === null || !!prior.ordinal === !!scope.ordinal)
      const replacePack = !contained && !(prior.pack && typeof prior.pack === 'object' && prior.pack.only)
        && prior.first === prior.last && scope.first === prior.first && scope.last === prior.last
        && blocks.length === 1 && !/只|仅|先|继续|接着|\b(?:continue|only|just)\b/iu.test(text)
      if (scope.first >= prior.first && scope.last <= prior.last
        && (contained || replacePack)
        && (!scope.frozen || state.projectId === null || state.projectId === scope.frozen.scriptId)
        && (!prior.serialDelivery || scope.first === prior.first
          && (!scope.serialDelivery || scope.serialDelivery === prior.serialDelivery))
        && (!scope.model || !prior.model
          || scope.model.modelId === prior.model.modelId && scope.model.resolution === prior.model.resolution)) {
        const cap = Math.min(prior.episodeBudgetCents ?? Infinity, scope.episodeBudgetCents ?? Infinity)
        const total = Math.min(prior.maxCents ?? Infinity, scope.maxCents ?? Infinity)
        const { frozen, ...selection } = prior
        return { ...state, messageId: event.data.id, projectId: scope.frozen?.scriptId ?? state.projectId,
          ...(shot ? { clarify: shot, clarifyCount: shot.shot.length } : scope.pack === null ? {} : { clarify: false }),
          grant: { ...selection, ...(!replacePack && frozen ? { frozen } : {}), ...scope,
            ...(prior.ordinal && scope.pack !== null && !scope.ordinal ? { ordinal: false } : {}),
            ...(interval || wholeOrder || replacePack || prior.packOrderId && scope.pack !== null ? { packOrderId: event.data.id } : {}),
            pack: wholeOrder ? null : scope.pack ?? prior.pack, ...(prior.model ? { model: prior.model } : {}),
            ...(Number.isFinite(total) ? { maxCents: total } : {}),
            ...(only ? { only } : {}), ...(Number.isFinite(cap) ? { episodeBudgetCents: cap } : {}) } }
      }
      return { ...state, messageId: event.data.id, grant: null, interrupted: true, clarify: false }
    }
    const packOrder = note ? undefined : interval ?? wholeOrder
    const plain = simple && !prior.pack
    const prepared = state.prepared?.round === state.messageId ? state.prepared : undefined
    const filtered = filteredProposal(text)
    const language = native && part && (!scope || previous)
      ? boardContext.directedText(bindCollectiveCards(productionInstruction(
        part.text.normalize('NFKC').replace(/(?<=\d)\s+(?=一(?:起|并|下|遍|次性|边))/gu, ''))) ?? '') : ''
    const proof = language ? operatorProof(language, event.data.id, prepared) : undefined
    const freshInterruptedOrder = state.interrupted && state.human && unbound && !state.paidScopeSeen
      && !state.parkedEpisodes && !state.clarify && state.cwd && isAbsolute(state.cwd)
      && event.data.id !== state.messageId && event.data.id !== state.grantId
      && proof?.boundary && !proof.boundary.priorRound && !proof.boundary.choiceRound
      && !/继续|恢复|照旧|原计划|刚才|上次|先前|原范围/u.test(language)
    if ((!scope || previous && scope.kind === 'episodes') && (!prior || plain) && !state.excluded.length
      && !state.scopeSourceId && !state.episodeCount && !state.startEpisode && !batch && (!countToReview || counted && prepared?.targets)
      && !state.retainBoundGrant
      && proof && !filtered) {
      const { evidence } = proof
      const priorEpisode = plain && prior.first === prior.last && !prior.only && !prior.packOrderId && !prior.priorRound
        ? prior.first : undefined
      const boundary = proof.boundary ?? proposalRelation(language, event.data.id, prepared, state.messageId, priorEpisode)
      const continuing = /继续|接着|原计划|照旧|刚才|先前|原范围/u.test(text)
      if (boundary && (!countToReview || boundary.priorRound || boundary.choiceRound)
        && sameProject(state, boundary.project)
        && (!state.interrupted || freshInterruptedOrder || prepared && boundary.priorRound === prepared.round)
        && (!continuing || previous || plain || prepared)) {
        const related = previous && (continuing || previous.slices.some(row => boundary.heldEpisodes?.includes(row.episode)
          || boundary.slices.some(next => row.episode === next.episode)))
        if (related && (continuing || previous.batchCeiling || previous.ceiling || previous.episodeCeiling || previous.missing
          || previous.priorRound || previous.title || previous.modelId || previous.resolution
          || previous.selectedModel || previous.orientation
          || previous.inventoryCount || previous.choiceRound)) {
          const narrowed = narrowPlan(previous, boundary)
          if (narrowed) return { ...state, boundary: narrowed, evidence, messageId: event.data.id }
          return { ...reset, grant: null, interrupted: true, clarify: false, messageId: event.data.id }
        }
        const replacement = priorEpisode && !continuing && !boundary.priorRound && boundary.heldEpisodes?.includes(priorEpisode)
        if (!scope && (!prior || replacement || plain && boundary.slices.every(row => selectedEpisode(prior, row.episode)))) {
          const terms = proof.boundary ? { boundary, evidence } : {
            evidence: { ...evidence, relations: boundary, ...(boundary.priorRound ? { prior_round: boundary.priorRound } : {}) },
          }
          return { ...reset, ...terms, projectId: boundary.project ?? state.projectId, human: true, interrupted: false,
            messageId: event.data.id, grantId: event.data.id, grant: null, clarify: false, clarifyCount: null,
            serialPresentations: {}, candidateStageCalls: {}, retainBoundGrant: false }
        }
      }
    }
    const candidate = !scope && !packOrder && native && !note && language
      && (!previous && !previousBoard && !prior || independent || activeRange)
      && !state.interrupted && !state.excluded.length && !state.scopeSourceId && !state.startEpisode && !state.episodeCount
      && (!state.retainBoundGrant || independent) && !batch && !filtered
      ? boardRequest(language, event.data.id, { round: state.messageId, board: state.board, prepared,
        independent: independent ?? activeRange?.source }) ?? hdOrder?.order
      : undefined
    const point = candidate?.objects.points[0]
    const board = candidate && sameProject(state, candidate.terms.project) && (!activeRange
      || candidate.mode === 'execute' && !candidate.choice && !candidate.terms.priorRound && !candidate.objects.counts.length
        && candidate.objects.points.length === 1 && point?.unit === 'episode' && !point.negative && point.whole
        && point.values.length === 1 && selectedEpisode(activeRange.grant, point.values[0] ?? null))
      ? candidate : undefined
    const unboundReference = !prepared && !prior && !previous && !previousBoard && /[这那]1?(?:个)?(?:镜|卡|包|段|集)/u.test(text)
      && !/第?\d+集|EP\d+/iu.test(text.replace(/[这那]1集/gu, ''))
      && (state.interrupted || state.evidence?.clauses.some(clause =>
        clause.roles.includes('condition') || clause.roles.includes('restriction')))
    return { ...reset, human: true, grant: packOrder ? { ...packOrder, packOrderId: event.data.id } : scope,
      ...(board ? { board } : {}),
      ...(!scope && proof ? { evidence: proof.boundary ? { ...proof.evidence, missing: ['current_scope' as const] } : proof.evidence } : {}),
      interrupted: !scope && !board && state.grant !== null,
      projectId: brief?.projectId ?? request?.frozen?.scriptId ?? (board ? board.terms.project ?? state.projectId : null),
      excluded: production?.excluded ?? (scope ? [] : state.excluded), retainBoundGrant: false,
      startEpisode: null, episodeCount: null, scopeSourceId: null, serialPresentations: {}, candidateStageCalls: {},
      messageId: event.data.id, grantId: event.data.id, clarifyCount: shot ? shot.shot.length : countToReview,
      ...(!scope && !countToReview && /[这那]1?(?:个)?(?:镜|卡|包|段)/u.test(text) ? { singleCandidate: true as const } : {}),
      clarify: board || !scope && (state.board?.mode === 'select' || state.prepared?.choiceOnly || /排期|日程|通知(?:里|中|书|稿|内容)/u.test(text)
        || unboundReference || assetPreparation
        || /停(?:下|住|掉|止)?(?:1下|了)?(?:吧|啊|呀|啦)?(?:$|[,。;!?\n])/u.test(text)
        || !filtered && videoProposalHasOtherPurpose(clauses)) ? false
        : shot || (resume !== undefined && !scope
          ? { kind: 'episodes', first: resume, last: resume, pack: null, continuation: true }
          : !scope && (batch?.limit ?? filtered
            ?? (countToReview !== null || canProposeVideoBatch(text) && (episodeOrder(text, 'limit') ?? true)))) }
  },
} satisfies ProjectionDefinition<'jubianPaidVideoIntent', State>

/** Rebuild the currently authorized scope from operator input even after compaction or restart. */
export const paidVideoIntent = {
  ...scopeProjection,
  apply(state, event): State {
    let next = scopeProjection.apply(state, event)
    const humanTurn = event.type === 'user/message' && event.data.source.kind === 'user' && !('principal' in event.data.source)
    if (next === state) return next
    if (humanTurn && next.messageId === event.data.id) {
      const [part, extra] = event.data.content
      const redirect = !extra && part?.type === 'text' ? videoProjectRedirect(productionInstruction(part.text)) : undefined
      if (redirect) next = { ...next, projectRedirect: { source: event.data.id, ...redirect } }
    }
    if (humanTurn && next.messageId === event.data.id && !next.interrupted && hasEstablishedScope(next)) {
      const [part, extra] = event.data.content
      const terms = liveTerms(next) ?? (next.board?.source === next.messageId ? next.board.terms : undefined)
      const ceiling = terms?.ceiling ?? (next.grant?.kind === 'episodes' ? next.grant.maxCents : undefined)
      if (!extra && part?.type === 'text' && ceiling && ceiling === explicitProjectCeiling(productionInstruction(part.text).replace(/[ \t]+/gu, ''))) {
        next = { ...next, projectCeilings: [...(state.projectCeilings ?? []), { source: event.data.id, cents: ceiling,
          project: terms?.project ?? next.projectId }] }
      }
    }
    const scoped = !next.paidScopeSeen && !hasEstablishedScope(next) && (state.paidScopeSeen || hasEstablishedScope(state))
      ? { ...next, paidScopeSeen: true as const } : next
    const fenced = !scoped.pausedBudget && !hasEstablishedScope(scoped) && hasSpendLimit(state) && humanTurn
      ? { ...scoped, pausedBudget: true as const, interrupted: true } : scoped
    if (event.type !== 'user/message' || event.data.source.kind !== 'user' || 'principal' in event.data.source
      || fenced.messageId !== event.data.id || fenced.grant || fenced.boundary || fenced.board?.mode === 'execute') return fenced
    const [part, extra] = event.data.content
    if (extra || part?.type !== 'text' || part.text.length > 2048) return fenced
    const text = productionInstruction(part.text).replace(/[ \t]+/gu, '')
    if (boardContext.pausedScope(text)) return { ...fenced, scopeNote: { source: event.data.id, kind: 'paused' } }
    if (boardContext.previewTurn(text.replace(/(^|[,;。!\n])暂(?=不)/gu, '$1暂时')) === 'view') {
      return { ...fenced, scopeNote: { source: event.data.id, kind: 'preparation_only' } }
    }
    const clauses = text.split(/[,;。!？?\n]+/u).filter(Boolean)
    if (clauses.length && clauses.every(clause => boardContext.inspection(operatorParts.groupsOf(clause, true)?.rest ?? clause) === 'quote')) {
      return { ...fenced, scopeNote: { source: event.data.id, kind: 'quote_only' } }
    }
    return fenced
  },
} satisfies ProjectionDefinition<'jubianPaidVideoIntent', State>

function selectedEpisode(scope: Pick<z.infer<typeof proposalLimit>, 'first' | 'last' | 'only'>, episode: number | null): boolean {
  return episode !== null && scope.first <= episode && scope.last >= episode
    && (scope.only === undefined || scope.only.includes(episode))
}

function wrongRedirectedProject(state: State, scriptId: number): boolean {
  return !!state.projectRedirect && state.projectRedirect.source === state.messageId && state.projectRedirect.scriptId !== scriptId
}

/** Test whether the proposed preview may be included in a human question.
 * @param state - Latest operator instruction.
 * @param target - Actual board read from a frozen preview.
 * @returns Whether project and any independently read episodes agree.
 */
export function canOfferPreview(state: State, target: VideoPaymentTarget): boolean {
  if (state.grant?.kind === 'episodes' && state.grant.currentEpisodeCap) return false
  if (wrongRedirectedProject(state, target.scriptId) || state.projectId !== null && state.projectId !== target.scriptId
    || state.excluded.length && (target.episode === null || state.excluded.includes(target.episode))) return false
  if (typeof state.clarify === 'object' && state.clarify.shot) {
    const [requested] = state.clarify.shot
    if (target.shotProof !== 'candidate' || state.clarify.shot.length !== 1 || (target.shotLabel ?? target.pack) !== requested
      || state.grant?.kind !== 'episodes'
      || state.grant.pack !== requested || !selectedEpisode(state.grant, target.episode)
      || state.grant.directory && !sameVideoProjectDirectory(state.grant.directory, target.projectDir)
      || state.grant.frozen && (state.grant.frozen.storyboardId !== target.storyboardId || state.grant.frozen.scriptId !== target.scriptId)
      || state.grant.model && (target.model?.modelId !== state.grant.model.modelId
        || target.model.resolution !== state.grant.model.resolution
        || state.grant.model.platformId && target.model.platformId !== state.grant.model.platformId)) return false
  }
  if (typeof state.clarify === 'object' && state.clarify.requestedModelId
    && target.model?.modelId !== state.clarify.requestedModelId) return false
  const filter = typeof state.clarify === 'object' ? state.clarify.filtered : undefined
  if (filter?.title && filter.title !== productionText(target.scriptName ?? basename(win32.basename(target.projectDir))).replace(/\s+/gu, '')) {
    return false
  }
  if (filter && (!target.model || filter.scriptId !== undefined && filter.scriptId !== target.scriptId
    || filter.modelId !== undefined
      && (target.model.modelId !== filter.modelId || target.model.resolution !== filter.resolution))) return false
  return !!state.clarify && !!state.cwd && target.retryId === undefined && (sameVideoProjectDirectory(state.cwd, target.projectDir)
    || state.clarify !== true && (state.clarify.continuation === true || !!state.clarify.filtered?.scriptId))
    && (state.clarify === true || selectedEpisode(state.clarify, target.episode) && includesPack(state.clarify.pack, target.pack))
}

/** One user-confirmed frozen batch, valid while its requesting human message is current. */
export type ConfirmedVideoPreviews = { messageId: string; keys: ReadonlySet<string>; projectDir?: string; scriptId?: number }

/**
 * A price ceiling changes neither the selected unit nor an explicit whole-episode reservation.
 * @param state - Operator projection for the proposed reservation.
 * @returns Whether the current selection requires all cards of a single episode.
 */
export function needsWholeEpisode(state: State): boolean {
  const selection = state.grant
  if (selection?.kind !== 'episodes' || selection.pack !== null || selection.first !== selection.last) return false
  if (!selection.actionOnly) return true
  const row = state.boundary?.slices.find(item => item.episode === selection.first)
  return !row || row.unit === 'episode'
}

/** Identity read from the verified provider board or failed job before a new paid operation. */
export interface VideoPaymentTarget {
  verifyVoice?: (name: string, receipt: string) => Promise<boolean>
  checkedAction?: { source: string; operation: 'generate' | 'fill_missing'; match?: BoardMatch | undefined }
  providerEpisodeId?: number | null
  shotLabel?: number
  shotMarkers?: readonly number[]
  singleShot?: boolean
  shotProof?: 'single' | 'candidate'
  orderedCards?: readonly number[]
  reservedCards?: readonly number[]
  reservedPacks?: readonly (number | undefined)[]
  replacement?: true
  scriptName?: string
  projectDir: string
  previewPath?: string
  scriptId: number
  key?: string
  /** Estimate supplied with the submission and validated by the budget parser, in CNY cents. */
  estimatedCents?: number
  reservation?: BudgetDecision
  episode: number | null
  storyboardId?: number
  pack?: number
  retryId?: number
  model?: z.infer<typeof requestedVideoModel>
}

/**
 * Require one complete provider episode when a whole-episode ceiling applies.
 * @param target - Preview with the validated provider inventory.
 * @param cards - Card IDs proposed or reserved together.
 */
export function assertCompleteEpisode(target: VideoPaymentTarget, cards: readonly (number | undefined)[]): void {
  const ids = new Set(cards)
  if (!target.orderedCards?.length || target.orderedCards.length !== ids.size
    || target.orderedCards.some(id => !ids.has(id))) {
    throw new JubianError('INVALID_ARGUMENT', '整集有总额上限，需核对完整卡清单并一次预留，保留预览，不要拆单试投。')
  }
}

/** Return the operator's per-episode ceiling in CNY cents when it is stricter than the ordinary submit policy. */
export type AssertVideoPaymentIntent = ((target: VideoPaymentTarget) => Promise<number | void>) & {
  reviewRetake?: (target: VideoPaymentTarget, previous: string[], amount: string) => Promise<boolean>
}

/**
 * Explain an unrecognized compound repair without changing its payment scope.
 * @param ctx - Host carrying the current operator and any delegated parent.
 * @param projection - Original operator intent, not model-authored approval.
 * @param agent - Calling conversation.
 * @param target - Identity read from the supplied validated preview.
 * @returns Observed request/preview fields and conditions still requiring evidence, or no specialized explanation.
 */
export function compoundRepairScopeFeedback(ctx: Context, projection: IntentReader | undefined,
  agent: Agent | undefined, target: VideoPaymentTarget): {
    kind: 'compound_repair_needs_review'
    grants_approval: boolean
    requested: {
      episode: number
      pack: number
      storyboard_id: number
      approximate_cost_cny?: string
      episode_total_limit_cny?: string
    }
    supplied_preview: {
      script_id: number
      episode: number | null
      pack: number | null
      storyboard_id: number
      idempotency_key: string
      matches_requested_target: boolean
    }
    required_evidence: string[]
    confirmation: { kind: 'native_exact_preview_question'; status: 'not_requested' }
  } | undefined {
  if (!agent || !projection || !target.key || !target.storyboardId) return
  for (const actor of operatorScopes(ctx, agent)) {
    const state = projection.stateOf(actor.session)
    if (state.grant || !state.human || !state.cwd || pendingOperator(actor)
      || !sameVideoProjectDirectory(state.cwd, target.projectDir)) continue
    const message = actor.session.deriveMessages().find(item => item.role === 'user'
      && item.source.kind === 'user' && item.id === state.messageId)
    if (!message) continue
    const [part, extra] = message.content.filter(block => block.type === 'text')
    if (!part || extra) continue
    const text = productionText(part.text), end = text.search(/[。\n]/u)
    if (end < 0) continue
    const requested = command(text.slice(0, end))
    const body = text.slice(end + 1).replace(/```[\s\S]*?(?:```|$)|"[^"]*(?:"|$)|'[^']*(?:'|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|\x60[^\x60]*(?:\x60|$)/gu, ' ')
    if (requested?.kind !== 'episodes' || requested.first !== requested.last || typeof requested.pack !== 'number'
      || /[?？]|示例|举例|引用|假设|如果|取消|撤销|撤回|暂停|暂缓|等我确认|只预览|仅预览/u.test(body)
      || /(?:不要|不得|禁止|先别|先不)[^。\n]{0,8}(?:提交|生成|下单|付款|付费)/u.test(body)
      || /(?:生成|制作|提交)第/u.test(body)) continue
    const cards = [...new Set([...body.matchAll(/分镜卡\s*#?(\d+)/gu)].map(item => Number(item[1])))]
    const card = cards[0]
    if (cards.length !== 1 || card === undefined || !Number.isSafeInteger(card) || card < 1
      || !/(?:仅|只)提交(?:生成)?分镜卡/u.test(body)
      || new RegExp('第\\s*0*' + String(requested.first) + '\\s*集(?:第\\s*' + String(requested.pack)
        + '\\s*镜)?\\s*(?:全部|仅|只)?只读', 'u').test(body)) continue
    const clauses = body.split(/[,，。;；\n]/u).map(clause => clause.trim())
    const groupedNumbers = /\d\s*[,，]\s*\d/u.test(body)
    const budgetClauses = clauses.filter(clause => /^(?:核对|确保|保证|要求)?第\s*\d+\s*集(?:的)?(?:总额|总成本|总费用|总预算)/u.test(clause))
    if (budgetClauses.length > 1) continue
    const budgetClause = budgetClauses[0]
    const money = '(?:[¥￥]\\s*(\\d+(?:\\.\\d{1,2})?)(?:元)?|(\\d+(?:\\.\\d{1,2})?)\\s*元)'
    const budget = budgetClause === undefined ? null : new RegExp('^(?:核对|确保|保证|要求)?第\\s*(\\d+)\\s*集(?:的)?'
      + '(?:总额|总成本|总费用|总预算)(?:在|不超过|上限(?:为|是)?)\\s*' + money + '(?:以内|内)?$', 'u').exec(budgetClause)
    if (budget && Number(budget[1]) !== requested.first) continue
    const submitClause = clauses.find(clause => /^(?:仅|只)提交(?:生成)?分镜卡/u.test(clause))
    const approximate = submitClause === undefined || /美元|美金|欧元|日元|港币|\b(?:USD|EUR|JPY|HKD)\b/iu.test(submitClause)
      ? null : new RegExp('约\\s*' + money + '(?![\\d.万亿千百角分元]|[,，]\\s*\\d|[A-Za-z])', 'u').exec(submitClause)
    const amount = (first: string | undefined, second: string | undefined) => {
      const value = first ?? second
      if (value === undefined) return
      const [whole, fraction = ''] = value.split('.')
      return Number.isSafeInteger(Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) ? value : undefined
    }
    const approximateCny = groupedNumbers ? undefined : amount(approximate?.[1], approximate?.[2])
    const totalCny = groupedNumbers ? undefined : amount(budget?.[2], budget?.[3])
    const matches = target.episode === requested.first && target.pack === requested.pack && target.storyboardId === card
    return {
      kind: 'compound_repair_needs_review' as const, grants_approval: false,
      requested: { episode: requested.first, pack: requested.pack, storyboard_id: card,
        ...(approximateCny === undefined ? {} : { approximate_cost_cny: approximateCny }),
        ...(totalCny === undefined ? {} : { episode_total_limit_cny: totalCny }) },
      supplied_preview: { script_id: target.scriptId, episode: target.episode, pack: target.pack ?? null,
        storyboard_id: target.storyboardId, idempotency_key: target.key,
        matches_requested_target: matches },
      required_evidence: [...(matches ? [] : ['requested_target_match']), 'original_preview_and_compound_scope_approval',
        ...(budgetClause === undefined ? [] : ['episode_total_cost_basis'])],
      confirmation: { kind: 'native_exact_preview_question' as const, status: 'not_requested' as const },
    }
  }
}

function compoundRepairExplanation(feedback: NonNullable<ReturnType<typeof compoundRepairScopeFeedback>>): string {
  const request = feedback.requested
  return `已识别第${request.episode}集第${request.pack}镜、分镜卡${request.storyboard_id}，已保留传入的冻结预览。`
    + (feedback.supplied_preview.matches_requested_target ? '' : '传入预览的卡或集镜与原话不一致，须先核实目标。')
    + '完整返工指令尚未与这一个原预览键建立原生批准，不能据此放行新付款。'
    + (request.episode_total_limit_cny !== undefined
      ? `本次范围检查也未证明该集全部费用在${request.episode_total_limit_cny}元内；基础视频额度不能替代整集全部费用。`
      : feedback.required_evidence.includes('episode_total_cost_basis') ? '该集预算条件的金额、币种及费用口径尚未核实。' : '')
    + '仍需核对卡、集镜、原预览及适用预算，并取得与这一预览绑定的原生选项答复。当前未请求、未签发该确认，保持未授权；不要重建预览或换键重发。'
}

/**
 * Detect operator input that has yet to enter the active session projection.
 * @param agent - Current owner or delegated worker about to return a preview.
 * @returns Whether unprocessed operator input must be handled before using the current scope.
 */
export const pendingOperator = (agent: Agent): boolean =>
  [...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(input => input.source.kind === 'user')

// Reuse successful native verification within one live session. On restart the recorded
// presentations are verified again against the actual project files before advancing.
type VerifiedPresentation = State['serialPresentations'][string] & { orderSeq: number }
const serialVerification = new WeakMap<Agent['session'], {
  grantId: string
  project: string
  episodes: Map<number, VerifiedPresentation>
}>()

async function assertSerialEpisode(ctx: Context, actor: Agent, state: State, target: VideoPaymentTarget,
  signal: AbortSignal): Promise<void> {
  const grant = state.grant
  if (grant?.kind !== 'episodes' || !grant.serialDelivery || !state.grantId) return
  const candidate = grant.serialDelivery === 'candidate'
  const project = realpathSync.native(target.projectDir)
  let known = serialVerification.get(actor.session)
  if (known?.grantId !== state.grantId || known.project !== project) {
    known = { grantId: state.grantId, project, episodes: new Map() }
    serialVerification.set(actor.session, known)
  }
  let previousSeq = -1
  let episode = grant.first
  for (; episode <= grant.last; episode++) {
    const item = state.serialPresentations[String(episode)]
    if (!item || (candidate && item.archive === undefined)) break
    const verifiedPresentation = known.episodes.get(episode)
    // Repeating verified evidence must not move its slot behind the next episode.
    const sameEvidence = verifiedPresentation !== undefined && verifiedPresentation.file === item.file
      && (!candidate || verifiedPresentation.archive?.sha256 === item.archive?.sha256
        && verifiedPresentation.archive?.draft === item.archive?.draft
        && verifiedPresentation.archive?.receipt === item.archive?.receipt
        && verifiedPresentation.archive?.project === item.archive?.project)
    const orderSeq = sameEvidence ? verifiedPresentation.orderSeq : item.seq
    if (orderSeq <= previousSeq) break
    signal.throwIfAborted()
    if (candidate || verifiedPresentation?.seq !== item.seq) {
      const verified = await ctx.serial('jubian/verify-serial-video-delivery', {
        session: actor.session, projectDir: target.projectDir, scriptId: target.scriptId, episode, file: item.file, signal,
        ...(candidate && item.archive !== undefined ? { archive: item.archive } : {}),
      })
      if (verified !== true) break
      known.episodes.set(episode, { ...item, orderSeq })
    }
    previousSeq = orderSeq
  }
  if (target.episode === episode && episode <= grant.last) return
  if (candidate) {
    const recovery = state.serialPresentations[String(episode)]?.archive === undefined
      ? '请用 drama_render stage_delivery 归档本集候选成片与同版草稿。'
      : '请核对本集已归档成片、同版草稿和回执，修复不一致后重新执行 drama_render stage_delivery。'
    throw new JubianError('INVALID_ARGUMENT', episode > grant.last
      ? '本次逐集制作的候选已全部归档，等待逐一验收。原有订单仍可继续查询。'
      : `当前逐集制作只可付费生成第${episode}集。${recovery}其他集可准备和回查原单。`)
  }
  throw new JubianError('INVALID_ARGUMENT', episode > grant.last
    ? '本次逐集制作已经正式交付完毕，原有订单仍可继续查询。'
    : `当前逐集制作只可付费生成第${episode}集。请继续完成本集的正式成片、草稿验证和呈现；其他集可准备和回查原单。`)
}

function operatorScopes(ctx: Context, agent: Agent): Agent[] {
  const lineage = [agent]
  const seen = new Set([agent.session.id])
  let actor = agent
  while (actor.session.header.origin === 'subagent') {
    const parentId = actor.session.header.parentSession
    if (!parentId || seen.has(parentId)) return []
    const parent = ctx.get('agents')?.get(parentId)
    if (!parent || parent.session.id !== parentId) return []
    seen.add(parentId)
    lineage.push(parent)
    actor = parent
  }
  return lineage.reverse()
}

async function projectCeiling(root: string, sessionId: string, state: State, scriptId: number): Promise<number | undefined> {
  const read = (file: string) => readFile(file, 'utf8').catch((error: unknown) => {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
    return undefined
  })
  let limit: number | undefined
  for (const entry of (state.projectCeilings ?? []).toReversed()) {
    if (entry.project !== null && entry.project !== scriptId) continue
    const original = contextPath(root, sessionId, entry.source)
    const binding = await read(original)
    if (!binding || !/^"[1-9]\d*"$/u.test(binding)) throw new JubianError('BUDGET_EXCEEDED',
      '无法核实原项目上限绑定的剧变项目。请保留预览，核对原项目、上限和已占账，不要下单或拆单。')
    if (binding !== JSON.stringify(String(scriptId))) continue
    limit = Math.min(entry.cents, limit ?? entry.cents)
    if (await read(original + '.project-ceiling') === String(entry.cents)) break
  }
  return limit
}

type ReceiptTarget = Pick<VideoPaymentTarget, 'scriptId' | 'storyboardId' | 'key'>

function receiptPath(root: string, session: string, round: string, target: ReceiptTarget): string {
  const identity = [session, round, target.scriptId, target.storyboardId, target.key]
  return join(root, 'video-prepared-receipts', createHash('sha256').update(JSON.stringify(identity)).digest('hex'))
}

function latestPreview(root: string, session: string, project: number, card: number): string {
  return join(root, 'video-prepared-receipts', createHash('sha256').update(JSON.stringify([session, project, card])).digest('hex'))
}

function previewRound(root: string, session: string, round: string): string {
  return join(root, 'video-prepared-receipts', createHash('sha256').update(JSON.stringify([session, round])).digest('hex'))
}

/**
 * Validate a count against the complete preview group, even when the proposal contains only one card.
 * @param root - Private ledger directory.
 * @param match - Host resolution of the operator's original selection and current limits.
 * @param directory - Project directory of the verified preview.
 * @returns Whether each required card has a current key from the referenced turn.
 */
export async function hasPreviewGroup(root: string, match: BoardMatch, directory: string): Promise<boolean> {
  const { project, priorRound } = match.boundary
  if (!project || !priorRound || !match.receiptCards?.length) return false
  const projectDir = realpathSync.native(directory)
  for (const storyboardId of match.receiptCards) {
    const path = latestPreview(root, match.owner, project, storyboardId)
    const record = await readFile(path, 'utf8').then<unknown>(value => JSON.parse(value)).catch(() => null)
    if (!Array.isArray(record) || record.length !== 2 || record[0] !== projectDir || typeof record[1] !== 'string') return false
    const file = receiptPath(root, match.owner, priorRound, { scriptId: project, storyboardId, key: record[1] })
    if (await readFile(file, 'utf8').catch(() => null) !== 'prepared') return false
  }
  return true
}

/** Check the operator's own most recent native preview, never a model-supplied label or key alone.
 * @param root - Host ledger root.
 * @param session - Operator session identity.
 * @param target - Validated native preview.
 * @param round - Optionally require preparation during this original operator turn as well.
 * @returns Whether the private receipt identifies exactly this project directory and preview.
 */
export async function hasCurrentPreview(root: string, session: string, target: VideoPaymentTarget, round?: string): Promise<boolean> {
  if (!target.storyboardId || !target.key) return false
  const stored = await readFile(latestPreview(root, session, target.scriptId, target.storyboardId), 'utf8').catch(() => null)
  return stored === JSON.stringify([realpathSync.native(target.projectDir), target.key])
    && (!round || await readFile(receiptPath(root, session, round, target), 'utf8').catch(() => null) === 'prepared')
}

/** Compare the actual directories used by the operator and a validated preview.
 * @param left - First project directory.
 * @param right - Second project directory.
 * @returns Whether both names resolve to the same existing directory path.
 */
export function sameVideoProjectDirectory(left: string, right: string): boolean {
  try { return relative(realpathSync.native(left), realpathSync.native(right)) === '' }
  catch { return false }
}

/** The native submission check needs an explicit card selection proposal. */
export class VideoActionsRequired extends JubianError {
  constructor() {
    super('INVALID_ARGUMENT', '请按实际目标卡 ID 和原预览、原键、逐卡报价调用 check_video_scope 并提供 actions，核对后原样回传。无需用户重说。')
  }
}

/**
 * Read the original scope for a missing-argument diagnostic.
 * @param root - The Host's transaction ledger root.
 * @param sessionId - The session that recorded the original scope.
 * @param state - The current, read-only video intent projection.
 * @param target - A frozen preview with independently resolved project and card identity.
 * @returns The verified scope and effective limit in cents, without a checked selection or approval.
 */
export async function missingActionContext(
  root: string, sessionId: string, state: State, target: VideoPaymentTarget,
): Promise<{ scope: NonNullable<ReturnType<typeof liveTerms>>; limit: number } | undefined> {
  const scope = liveTerms(state)
  if (!scope || !state.human || state.interrupted || state.pausedBudget || state.clarify || state.grant || state.board
    || state.grantId !== scope.source || !state.cwd || !sameVideoProjectDirectory(state.cwd, target.projectDir)
    || state.projectId !== null && state.projectId !== target.scriptId || scope.project !== undefined && scope.project !== target.scriptId
    || scope.priorRound || scope.choiceRound || scope.selectedModel || scope.orientation || scope.title
    || scope.inventoryCount || scope.missing || scope.batchCeiling || scope.episodeCeiling
    || scope.slices.some(row => row.unit !== 'episode' && row.unit !== 'pack')) return
  const project = await readFile(contextPath(root, sessionId, scope.source), 'utf8').catch(() => null)
  const witness = await readFile(actionPointer(root, sessionId), 'utf8').catch(() => null)
  if (project !== JSON.stringify(String(target.scriptId)) || witness !== scopeWitness(state)) return
  const carried = await projectCeiling(root, sessionId, state, target.scriptId)
  return { scope, limit: Math.min(scope.ceiling ?? Infinity, carried ?? Infinity, Number.MAX_SAFE_INTEGER) }
}

/** Associate a native, successfully frozen preview with its original operator turn. A completion after
 * an operator changes their instruction cannot enter either turn's list of previously prepared cards.
 * @param ctx - Owning Host.
 * @param projection - Registered operator intent reader.
 * @param agent - Calling conversation or its registered delegated worker.
 * @param root - Host's transaction ledger.
 * @param warnings - Preparation report collecting optional receipt-storage diagnostics.
 * @returns Native prepare callback for the current invocation, if there is a live operator.
 */
export function preparedVideoRecorder(ctx: Context, projection: IntentReader | undefined, agent: Agent | undefined,
  root: string, warnings: Set<string>): ((target: VideoPaymentTarget) => void) | undefined {
  if (!projection || !agent) return
  const scopes = operatorScopes(ctx, agent).map(actor => ({ actor, initial: projection.stateOf(actor.session) }))
  return (target: VideoPaymentTarget) => {
    for (const { actor, initial } of scopes) {
      if (!initial.messageId || !initial.cwd || pendingOperator(actor)
        || projection.stateOf(actor.session).messageId !== initial.messageId) continue
      const path = receiptPath(root, actor.id, initial.messageId, target)
      try {
        mkdirSync(dirname(path), { recursive: true })
        if (initial.previewRequest) {
          const group = previewRound(root, actor.id, initial.messageId)
          mkdirSync(group, { recursive: true })
          writeFileSync(join(group, basename(path)), '', { mode: 0o600 })
        }
        if (target.storyboardId && target.key) {
          const pointer = [realpathSync.native(target.projectDir), target.key]
          writeFileSync(latestPreview(root, actor.id, target.scriptId, target.storyboardId), JSON.stringify(pointer), { mode: 0o600 })
        }
        if (sameVideoProjectDirectory(initial.cwd, target.projectDir)) writeFileSync(path, 'prepared', { mode: 0o600 })
      } catch { warnings.add('预览已保留；本机未能保存本轮预览回执。如需付费生成，可直接指定分镜卡 ID。') }
    }
  }
}

/**
 * Match a verified operator intent in this Session and project. A registered delegated child uses its
 * parent's live scope and can only narrow it. The coordinator forwards real user inputs verbatim.
 * @param ctx - Owning Host.
 * @param projection - Host-owned intent projection.
 * @param agent - Calling Muse conversation or delegated worker.
 * @param target - Actual identity, after live preview validation.
 * @param ledgerRoot - Host-owned ledger storing the project pinned to each operator grant.
 * @param confirmed - Optional exact previews confirmed in a Host-owned question for this request.
 * @param persist - Write a first-use project binding only when checking a real submission.
 * @param signal - Cancel any formal delivery verification with the initiating tool call.
 * @param chooseProject - Interactive project selection when the Host permits a question.
 * @param reportProjectCeiling - Verified cumulative cap for aggregating the priced preflight selection.
 * @returns A request-specific per-episode video ceiling in CNY cents, if the operator set one.
 */
export async function assertPaidVideoIntent(ctx: Context, projection: IntentReader | undefined, agent: Agent | undefined,
  target: VideoPaymentTarget, ledgerRoot: string, confirmed?: ConfirmedVideoPreviews, persist = true,
  signal = new AbortController().signal, chooseProject?: (labels: string[]) => Promise<string | undefined>,
  reportProjectCeiling?: (cents: number) => void): Promise<number | undefined> {
  signal.throwIfAborted()
  const permits = (state: State) => {
    if (!state.cwd
      || wrongRedirectedProject(state, target.scriptId)
      || (state.projectId !== null && state.projectId !== target.scriptId)
      || (state.excluded.length && (target.episode === null || state.excluded.includes(target.episode)))) return false
    if (state.boundary?.source === state.messageId) {
      if (state.board && (state.boundary.project !== target.scriptId || !target.checkedAction?.match)) return false
      const selection = state.boundary.slices.find(row => row.episode === target.episode)
      if (state.boundary.resolution && state.boundary.resolution !== target.model?.resolution.toLowerCase()
        || state.boundary.modelId && state.boundary.modelId !== target.model?.modelId.toLowerCase()) return false
      if (!selection || !target.checkedAction || !withinSelection(selection, target)) return false
    }
    if (confirmed && target.key && confirmed.messageId === state.messageId && confirmed.keys.has(target.key)) {
      return canOfferPreview(state, target) && (sameVideoProjectDirectory(state.cwd, target.projectDir)
        || confirmed.projectDir === target.projectDir && confirmed.scriptId === target.scriptId)
    }
    const scope = state.grant
    const shots = typeof state.clarify === 'object' && state.clarify.shot
    if (shots && (target.shotProof !== 'single' || !target.shotLabel || !shots.includes(target.shotLabel))) return false
    if (!scope) return false
    switch (scope.kind) {
      case 'project': return scope.first === undefined || target.episode !== null && target.episode >= scope.first
      case 'prepared': return Boolean(target.key && target.storyboardId && (!scope.unique || target.retryId === undefined))
      case 'retry': return scope.id === target.retryId
      case 'storyboard': return scope.id === target.storyboardId
      case 'storyboards': return target.retryId === undefined && target.storyboardId !== undefined && scope.ids.includes(target.storyboardId)
      case 'episodes': return (scope.directory === undefined || sameVideoProjectDirectory(scope.directory, target.projectDir))
        && (!scope.actionOnly && !scope.missingOnly || target.checkedAction?.source === state.messageId
          && (!scope.missingOnly || target.checkedAction.operation === 'fill_missing'))
        && (!scope.currentEpisodeCap || !!scope.episodeBudgetCents && !!target.providerEpisodeId
          && !!target.storyboardId && target.orderedCards?.includes(target.storyboardId) === true)
        && (!scope.frozen || scope.frozen.scriptId === target.scriptId && scope.frozen.storyboardId === target.storyboardId)
        && (scope.only === undefined || target.retryId === undefined)
        && selectedEpisode(scope, target.episode)
        && includesPack(scope.pack, scope.ordinal
          ? target.storyboardId && target.orderedCards && target.orderedCards.indexOf(target.storyboardId) + 1
          : shots ? target.shotLabel : target.pack)
        && (!scope.packOrderId || target.retryId === undefined)
        && (scope.model === undefined || scope.model.modelId === target.model?.modelId
          && scope.model.resolution === target.model.resolution
          && (!scope.model.platformId || scope.model.platformId === target.model.platformId))
    }
  }
  const pin = async (identity: string, state: State) => {
    if (!state.grantId) throw new Error('制作授权缺少原始用户消息。')
    const shown = state.grant?.kind === 'prepared' ? state.grant.presented : undefined
    if (shown && persist && target.checkedAction?.source !== state.messageId) {
      throw new JubianError('INVALID_ARGUMENT', '请用实际卡片及原预览、原键和报价先核对 check_video_scope，再带回 actions。无需用户重说。')
    }
    if (shown && state.grant?.kind === 'prepared' && (!target.previewPath || relative(shown.path, target.previewPath) !== ''
      || shown.episode !== undefined && shown.episode !== target.episode || shown.pack !== undefined && shown.pack !== target.pack
      || !state.cwd || !sameVideoProjectDirectory(state.cwd, target.projectDir)
      || await readFile(actionPointer(ledgerRoot, identity), 'utf8').catch(() => null) !== scopeWitness(state)
      || !await hasCurrentPreview(ledgerRoot, identity, target, state.grant.round))) {
      throw new JubianError('INVALID_ARGUMENT', previewPresentationRequired)
    }
    const pack = state.grant?.kind === 'episodes' && state.grant.pack
    if (target.reservation && pack && typeof pack === 'object' && pack.only) {
      const requested = pack.only
      const actual = state.grant?.kind === 'episodes' && state.grant.ordinal
        ? target.reservedCards?.map(id => target.orderedCards && target.orderedCards.indexOf(id) + 1) : target.reservedPacks
      if (!actual || actual.length !== requested.length || requested.some(id => !actual.includes(id))) {
        throw new JubianError('INVALID_ARGUMENT', '只可按用户指定的离散分包整批预留，请补齐原预览，不自动改成连续范围。')
      }
    }
    const limit = state.grant?.kind === 'episodes' ? state.grant.maxCents
      : typeof state.clarify === 'object' && state.clarify.filtered?.maxCents
    if (limit && target.reservation) assertRequestReservation(limit, target.reservation)
    const carried = await projectCeiling(ledgerRoot, identity, state, target.scriptId)
    if (carried !== undefined) {
      if (target.retryId !== undefined && !target.reservation) throw new JubianError('BUDGET_EXCEEDED',
        '原项目上限仍有效。新的供应商重试没有可核实的预留报价，只能回读原单，未发送请求。')
      if (target.reservation) assertRequestReservation(carried, target.reservation)
      reportProjectCeiling?.(carried)
    }
    if (state.grant?.kind === 'episodes' && (limit || state.grant.currentEpisodeCap)
      && target.reservation && needsWholeEpisode(state)) {
      assertCompleteEpisode(target, target.reservedCards ?? [target.storyboardId])
    }
    const original = contextPath(ledgerRoot, identity, state.grantId)
    if (state.boundary?.source === state.messageId) {
      const record = await readFile(actionPointer(ledgerRoot, identity), 'utf8').catch((error: unknown) => {
        throw new ActionRecordError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'action_record_missing' : 'action_record_unreadable')
      })
      if (record !== scopeWitness(state)) {
        throw new ActionRecordError(record === '' ? 'action_record_inactive' : 'action_record_mismatch')
      }
    }
    const manifest = typeof state.clarify === 'object' && state.clarify.filtered?.manifest
    if (manifest && confirmed && state.cwd) assertManifest(original, state.cwd, manifest, confirmed.keys)
    if (state.grant?.kind === 'episodes' && state.grant.packOrderId) {
      if (state.grant.frozen) {
        const key = await readFile(contextPath(ledgerRoot, identity, state.grant.frozen.requestId) + '.preview', 'utf8').catch(() => null)
        if (!target.key || key !== JSON.stringify([realpathSync.native(target.projectDir), target.key])) throw new JubianError('INVALID_ARGUMENT',
          '未找到这条指令前在本会话准备的同卡原预览，或指纹已变。请回原会话核对分镜和预览差异；不得换键重发。')
      }
      const live = await readFile(contextPath(ledgerRoot, identity, state.grant.packOrderId) + '.pack', 'utf8').catch(() => null)
      if (live !== scopeWitness(state)) throw new JubianError('INVALID_ARGUMENT',
        '无法核实本次分包指令的原始记录。保留原预览并核对已有订单，不能将升级前未通过的指令自动转为付费提交。')
    }
    if (state.grant?.kind === 'episodes' && target.replacement && !state.grant.packOrderId
      && await readFile(original + '.episode', 'utf8').catch(() => null) !== JSON.stringify(target.scriptId)) {
      throw new JubianError('INVALID_ARGUMENT', '替代卡缺少当前项目的原始制作记录。请先核对原单及绑定，再选择确切的替代卡，不要按旧授权重投。')
    }
    if (state.cwd && !sameVideoProjectDirectory(state.cwd, target.projectDir)) {
      await verifyChildProject(original, state.cwd, target, persist ? chooseProject : undefined, signal,
        confirmed?.messageId === state.messageId && confirmed.projectDir === target.projectDir && confirmed.scriptId === target.scriptId
        || state.grant?.kind === 'episodes' && state.grant.frozen?.scriptId === target.scriptId)
      if (persist) {
        signal.throwIfAborted()
        await ctx.get('workspaceRegistry')?.create(target.projectDir)
      }
    } else if (lstatSync(original + '.children', { throwIfNoEntry: false }) || lstatSync(original + '.selection', { throwIfNoEntry: false })) {
      throw new JubianError('INVALID_ARGUMENT', directoryHelp)
    }
    if (state.grant?.kind === 'episodes' && state.grant.voice) {
      const { name, receipt } = state.grant.voice
      if (!receipt || !await target.verifyVoice?.(name, receipt)) throw new JubianError('INVALID_ARGUMENT', voiceInputRequired)
    }
    const round = state.grant?.kind === 'prepared' ? state.grant.round
      : state.grant?.kind === 'episodes' ? state.grant.priorRound : undefined
    if (round) {
      const file = receiptPath(ledgerRoot, identity, round, target)
      if (state.board?.uniquePreview || state.grant?.kind === 'prepared' && state.grant.unique && !state.grant.presented) {
        const cards = await readdir(previewRound(ledgerRoot, identity, round)).catch(() => [])
        if (cards.length !== 1 || cards[0] !== basename(file) || !await hasCurrentPreview(ledgerRoot, identity, target)) {
          throw new JubianError('INVALID_ARGUMENT',
            '无法核实上一轮唯一且未变的预览。请先查原单和本会话的预览记录；有多个候选时只澄清目标，不重复生成。')
        }
      }
      if (await readFile(file, 'utf8').catch(() => null) !== 'prepared') throw new JubianError('INVALID_ARGUMENT',
        '这张卡的当前预览不在用户本轮批准的预览清单中。请保留预览；用户可以直接指定需要提交的卡。')
    }
    const sourceId = state.scopeSourceId ?? state.boundary?.choiceRound
    if (sourceId !== undefined) {
      const sourceProject = await readFile(contextPath(ledgerRoot, identity, sourceId), 'utf8').catch(() => null)
      if (sourceProject !== JSON.stringify(String(target.scriptId))) throw new JubianError('INVALID_ARGUMENT',
        '不能核实前一条集数或起点与当前剧变项目相同。请在当前项目用一句话指定起始集和集数。')
    }
    const originalProject = await readFile(original, 'utf8').catch(() => null)
    if (originalProject === null && (state.retainBoundGrant
      || state.grant?.kind === 'episodes' && state.grant.boundProjectRequired)) {
      throw new JubianError('INVALID_ARGUMENT', '无法核实原制作指令绑定的剧变项目。请在对应项目工作区确认项目后再提交。')
    }
    if (originalProject !== null && originalProject !== JSON.stringify(String(target.scriptId))) {
      throw new JubianError('INVALID_ARGUMENT', '项目绑定已改变，原制作指令仅适用于原项目。')
    }
    if (state.grant?.kind === 'project') {
      const bounds = frozenSeriesBounds(ledgerRoot, identity, state.grantId, target.scriptId, target.projectDir, state.grant.last, persist)
      assertSeriesEpisode(bounds, target.episode)
    }
    const key = createHash('sha256').update(JSON.stringify([identity, state.grantId])).digest('hex')
    const folder = join(ledgerRoot, 'video-intent-projects'), path = join(folder, key + '.json')
    if (state.grant?.kind === 'episodes' && target.pack && target.key && target.storyboardId) {
      const slot = join(folder, key + '.' + String(target.episode) + '.' + String(target.pack))
      const frozen = JSON.stringify([target.scriptId, target.storyboardId, target.key])
      try {
        if (await readFile(slot, 'utf8') !== frozen) throw new JubianError('INVALID_ARGUMENT',
          '同一集包已有其他分镜卡或预览指纹占用，请先查原单。不会自动提交同名替代卡或换键重发。')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        if (persist && target.reservation) {
          await mkdir(folder, { recursive: true })
          await writeFileAtomic(slot, frozen, { mode: 0o600 })
        }
      }
    }
    const checkBinding = async () => {
      try {
        if (Number(await readFile(path, 'utf8')) !== target.scriptId) {
          throw new JubianError('INVALID_ARGUMENT', '项目绑定已改变，原制作指令仅适用于原项目。')
        }
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
        return false
      }
      return true
    }
    if (!persist) {
      // Windows may report ENOENT for a child of a regular file. A damaged ledger is not a new binding.
      if (statSync(folder, { throwIfNoEntry: false })?.isDirectory() === false) throw new Error('无法读取项目制作授权目录。')
      await checkBinding()
      return
    }
    if (await checkBinding()) return
    await mkdir(folder, { recursive: true })
    await withFileLock(path, async () => {
      if (!await checkBinding()) await writeFileAtomic(path, String(target.scriptId), { mode: 0o600 })
    }, { signal })
  }
  if (agent && projection) {
    const scopes = () => {
      const actors = operatorScopes(ctx, agent)
      if (actors.some(pendingOperator)) return []
      const active = actors.map((actor) => {
        const snapshot = projection.stateOf(actor.session)
        const match = target.checkedAction?.match
        const state = target.checkedAction ? actionState(snapshot, match?.owner === actor.id ? match : undefined) : snapshot
        if (state.grant || state.clarify || !state.human) assertLatestInstruction(ledgerRoot, actor.session.id, state.messageId)
        return { actor, state }
      })
        .filter(({ state }, index) => index === 0 || state.human)
      return active.every(({ state }) => permits(state)) ? active : []
    }
    const approved = scopes()
    if (approved.length) {
      for (const { actor, state } of approved) {
        if (state.grant?.kind === 'prepared' && state.grant.presented && actor !== agent) {
          throw new JubianError('INVALID_ARGUMENT', previewPresentationRequired)
        }
        if (state.grant?.kind === 'episodes' && state.grant.serialDelivery && actor !== agent) {
          throw new JubianError('INVALID_ARGUMENT', '逐集制作由收到授权的原会话提交。子任务仍可准备分镜或查原单。')
        }
        await assertSerialEpisode(ctx, actor, state, target, signal)
        await pin(actor.id, state)
      }
      signal.throwIfAborted()
      const current = scopes()
      if (approved.length === current.length && approved.every(({ actor, state }, index) =>
        actor === current[index]?.actor && state.messageId === current[index].state.messageId
        && (state.grant?.kind !== 'episodes' || !state.grant.voice || state.grant === current[index].state.grant)
        && (state.grant?.kind !== 'episodes' || !state.grant.serialDelivery
          || state.serialPresentations === current[index].state.serialPresentations))) {
        const caps = approved.flatMap(({ state }) => state.grant?.kind === 'episodes'
          && state.grant.episodeBudgetCents !== undefined ? [state.grant.episodeBudgetCents] : [])
        return caps.length ? Math.min(...caps) : undefined
      }
    }
  }
  const currentIntent = agent && projection?.stateOf(agent.session)
  if (currentIntent?.pausedBudget) {
    throw new JubianError('INVALID_ARGUMENT', '这批制作已暂停且有原预算限制。先只读核对原订单、已占用费用和原上限。不能将续做当成新预算，也不必重发固定口令。')
  }
  if (currentIntent && liveTerms(currentIntent)) {
    if (!target.checkedAction) throw new VideoActionsRequired()
    throw new JubianError('INVALID_ARGUMENT', '本卡不在当前操作的集号、分包、顺序或取舍范围内。先核对真实卡片与原单，不把不同集的分包混用。')
  }
  if (currentIntent?.clarify && currentIntent.clarifyCount && !currentIntent.grant) {
    throw new JubianError('INVALID_ARGUMENT', countedBatchHint(currentIntent.clarifyCount))
  }
  const expectedModel = currentIntent?.grant?.kind === 'episodes' && currentIntent.grant.model
  if (expectedModel && currentIntent.cwd && sameVideoProjectDirectory(currentIntent.cwd, target.projectDir)
    && (target.model?.modelId !== expectedModel.modelId || target.model.resolution !== expectedModel.resolution)) {
    throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖这个冻结预览的模型和画质。请按制作指令核对后保留原预览与原键。')
  }
  if (agent && projection) {
    const lineage = operatorScopes(ctx, agent)
    if (!lineage.length) {
      throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖这次付费提交：无法核实原任务与当前子任务的关联。请回原制作任务核对进度和原单，保留预览，不要重新下单。')
    }
    if (lineage.some(pendingOperator)) {
      throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖这次付费提交：还有未处理的用户消息。先处理新指令，再核对原范围，不要重复询问或提交。')
    }
    const states = lineage.map(actor => projection.stateOf(actor.session))
    const restricted = states.find(state =>
      state.grant?.kind === 'episodes' && (!selectedEpisode(state.grant, target.episode)
        || target.episode !== null && state.excluded.includes(target.episode)))
    if (restricted) {
      if (target.episode === null) {
        throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖这个视频任务：无法从卡名核实集号。保留预览，先核对分镜卡及所属集数。这不是付费通道故障，不要反复重试或扩大范围。')
      }
      throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖这个视频任务的集数，或用户已排除该集。保留预览，仅继续原范围内的工作，不要扩大范围或切换为无人值守。')
    }
    if (states.some(state => state.grant?.kind === 'episodes' && !includesPack(state.grant.pack, target.pack))) {
      throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖该分包，或无法核实卡名中的包号。保留预览，先核对集号、包号和原订单。可一次指定同集连续分包，无需逐包发送或改为整集。')
    }
  }
  const missingStart = currentIntent?.episodeCount
  if (missingStart != null) throw new JubianError('INVALID_ARGUMENT',
    `本次只做 ${missingStart} 集，尚未指定从哪一集开始。请在此项目会话告知“从第几集开始”；收到起点后按这个数量连续制作。已保留预览。`)
  if (currentIntent?.scopeNote?.kind === 'upscale_only' && currentIntent.scopeNote.source === currentIntent.messageId) {
    throw new JubianError('INVALID_ARGUMENT', existingVideoUpscaleGuidance)
  }
  if (currentIntent && wrongRedirectedProject(currentIntent, target.scriptId)) throw new VideoProjectRedirectMismatch()
  const feedback = compoundRepairScopeFeedback(ctx, projection, agent, target)
  if (feedback) throw new JubianError('INVALID_ARGUMENT', compoundRepairExplanation(feedback))
  if (currentIntent?.interrupted && !currentIntent.clarify) {
    throw new JubianError('INVALID_ARGUMENT', '最新消息没有覆盖这次付费提交，已停止沿用之前的制作范围。保留预览，尊重暂停或取消，不要重试。若用户希望继续，只需确认要生成的集数或分镜，不必逐卡发送或开启无人值守。')
  }
  throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖这个视频任务的制作指令。Muse 在本地拦截了本次新增请求，不代表剧变账号缺权限。请核对原项目、集包、卡和预览，不要绕过检查、反复重试或建议开启无人值守。普通生成无需逐卡确认。')
}

function countedBatchHint(count: number): string {
  return `请免费收齐同项目的 ${count} 张不同分镜卡和各自的原预览键，再用 submit_video_batch 整批询问一次。保留已有预览，无需用户逐卡发指令。`
}

const countedDecision = z.object({ approved: z.boolean(), scriptId: z.number().int().positive(), projectDir: z.string().optional(),
  estimates: z.record(z.string(), z.number().int().positive().nullable()) })

/** Ask once about the exact prepared batch when a person's generation request leaves its target implicit.
 * @param ctx - Owning Host.
 * @param projection - Host-owned operator input.
 * @param agent - Active operator conversation.
 * @param targets - Fresh validated previews, excluding read-only replays.
 * @param signal - Calling turn's cancellation signal.
 * @param proposed - Last operator turn offered by this Host for each live session.
 * @param ledgerRoot - Host-owned store for a counted instruction's original approved or declined batch.
 * @param ledger - Live project ledger used to check existing exposure before presenting a charge.
 * @returns Permission bound to the current operator message and the exact preview keys.
 */
export async function confirmImplicitVideoTargets(ctx: Context, projection: IntentReader | undefined,
  agent: Agent, targets: readonly VideoPaymentTarget[], signal: AbortSignal,
  ledgerRoot?: string, proposed?: WeakMap<Agent['session'], string>, ledger?: JubianLedger): Promise<ConfirmedVideoPreviews | undefined> {
  const current = projection?.stateOf(agent.session)
  const cwd = current?.cwd, first = targets[0]
  const shot = typeof current?.clarify === 'object' && current.clarify.shot
  if (!current?.clarify || current.grant && !shot || !current.messageId || !cwd || !first || agent.session.header.origin === 'subagent'
    || pendingOperator(agent)) return
  const messageId = current.messageId
  if (current.singleCandidate && targets.length !== 1) return
  if (ledgerRoot) assertLatestInstruction(ledgerRoot, agent.session.id, messageId)
  const keys = new Set<string>()
  const estimates = new Map<string, number | null>()
  for (const item of targets) {
    if (!item.key || item.scriptId !== first.scriptId || item.projectDir !== first.projectDir || !canOfferPreview(current, item)) return
    keys.add(item.key)
    estimates.set(item.key, item.estimatedCents ?? null)
  }
  const questions = ctx.get('userQuestions')
  const stale = () => signal.aborted || pendingOperator(agent) || projection?.stateOf(agent.session).messageId !== current.messageId
  if (!questions || stale() || proposed?.get(agent.session) === current.messageId) return
  const label = '提交以上分镜生成视频（计费）'
  const outside = !sameVideoProjectDirectory(cwd, first.projectDir)
  if (outside) {
    if (!ledgerRoot) return
    await verifyChildProject(contextPath(ledgerRoot, agent.id, messageId), cwd, first, undefined, signal, true)
    if (stale() || proposed?.get(agent.session) === messageId) return
  }
  const location = outside ? '项目目录：' + first.projectDir + '。' : ''
  const filtered = current.clarify !== true && current.clarify.filtered ? current.clarify : undefined
  const manifest = filtered?.filtered?.manifest
  if (manifest && ledgerRoot) assertManifest(contextPath(ledgerRoot, agent.id, messageId), cwd, manifest, keys)
  const ask = async (carried?: number) => {
    if (ledger) {
      const limit = current.grant?.kind === 'episodes' ? current.grant.maxCents : filtered?.filtered?.maxCents
      await assertProposalExposure(ledger, first.scriptId, Math.min(limit ?? Infinity, carried ?? Infinity, Number.MAX_SAFE_INTEGER),
        targets.map(item => item.estimatedCents))
      if (stale()) return false
    }
    const cost = (cents: number) => `¥${(cents / 100).toFixed(2)}`
    const list = targets.map(item => `分镜卡 ${item.storyboardId}（${item.episode ? `第${item.episode}集` : '集号未登记'}，`
      + (shot && item.shotMarkers ? `卡内镜号 ${item.shotMarkers.join('、')}，` : '')
      + (item.pack ? `P${item.pack}，` : '') + (item.model ? `${item.model.modelId}/${item.model.resolution}，` : '')
      + (item.estimatedCents === undefined ? '费用待定' : `预估 ${cost(item.estimatedCents)}`) + '）').join('、')
    const total = targets.reduce((sum, item) => sum + (item.estimatedCents ?? NaN), 0)
    const estimate = Number.isSafeInteger(total) ? `预估合计 ${cost(total)}` : '总费用待定'
    if (filtered && (!Number.isSafeInteger(total) || total > (filtered.filtered?.maxCents ?? Number.MAX_SAFE_INTEGER))) {
      throw new JubianError('INVALID_ARGUMENT', '本批预估费用不全或超过用户给出的金额，保留预览，不要拆单。')
    }
    const note = shot ? '你指定第' + String(shot[0]) + '镜，下面是已核实的原预览。镜号和包号不一定对应，提交会生成整张卡（可能包含多个镜头），请核对是否就是这一张。'
      : filtered ? '仅提交下列候选，不包含同名的其他卡。请核实角色、场景、声线和卡片版本。模型：'
      + [...new Set(targets.map(item => `${item.model?.modelId}/${item.model?.resolution}`))].join('、') + '。' : ''
    const answer = await questions.ask({ agent, signal, questions: [{ id: 'jubian-confirm-exact-previews',
      question: `剧变项目 ${first.scriptId}，${location}${note}本次准备了 ${list}。${estimate}。现在提交这 ${targets.length} 张卡生成视频吗？`,
      options: [{ label: '仅保留预览' }, { label }] }] })
    return !stale() && answer.answers[0]?.selected.length === 1 && answer.answers[0].selected[0] === label
  }
  const approval = { messageId, keys, ...(outside ? { projectDir: first.projectDir, scriptId: first.scriptId } : {}) }
  const count = current.clarifyCount ?? ((filtered || ledger) && targets.length)
  if (!count) {
    proposed?.set(agent.session, messageId)
    return await ask() ? approval : undefined
  }
  if (!ledgerRoot || targets.some(item => !item.storyboardId || item.retryId !== undefined)) return

  const file = join(ledgerRoot, 'video-intent-batches', createHash('sha256')
    .update(JSON.stringify([agent.id, messageId])).digest('hex') + '.json')
  await mkdir(dirname(file), { recursive: true })
  return await withFileLock(file, async () => {
    if (stale()) return
    const stored = await readFile(file, 'utf8').catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    if (stored !== null) {
      const prior = countedDecision.parse(JSON.parse(stored))
      if (!prior.approved) throw new JubianError('INVALID_ARGUMENT', '本轮用户已选择保留预览。')
      if (prior.scriptId !== first.scriptId || (prior.projectDir !== undefined || filtered) && prior.projectDir !== first.projectDir
        || [...keys].some(key => !Object.hasOwn(prior.estimates, key)
        || prior.estimates[key] !== estimates.get(key))) {
        throw new JubianError('INVALID_ARGUMENT', '本轮整批确认仅覆盖原预览键及原预估费用，当前范围已变化。')
      }
      return approval
    }
    if (filtered && !manifest
      && new Set(targets.map(item => item.episode)).size !== (filtered.only?.length ?? filtered.last - filtered.first + 1)) {
      throw new JubianError('INVALID_ARGUMENT', '请先收齐指令范围内各集待选的原预览，整批核对一次；不要逐张发送或加入重复卡。')
    }
    if (typeof current.clarify === 'object' && current.clarify.only
      && current.clarify.only.some(episode => !targets.some(target => target.episode === episode))) {
      throw new JubianError('INVALID_ARGUMENT', '请按用户指定的集数收齐候选，排除已跳过的集，不能拆单。')
    }
    if (typeof current.clarify === 'object' && current.clarify.pack && new Set(targets.map(item => item.pack)).size !== count) {
      throw new JubianError('INVALID_ARGUMENT', '请按指定范围每包选择一张核实过的分镜卡，再一次确认整批预览。')
    }
    if (keys.size !== count || targets.length !== count || new Set(targets.map(item => item.storyboardId)).size !== count) {
      throw new JubianError('INVALID_ARGUMENT', countedBatchHint(count))
    }
    const carried = ledger ? await projectCeiling(ledgerRoot, agent.id, current, first.scriptId) : undefined
    const approved = await ask(carried)
    const decision = { approved, scriptId: first.scriptId, projectDir: first.projectDir,
      estimates: Object.fromEntries(estimates) }
    await writeFileAtomic(file, JSON.stringify(decision), { mode: 0o600 })
    if (!approved) proposed?.set(agent.session, messageId)
    if (!approved) throw new JubianError('INVALID_ARGUMENT', '本轮未批准付费提交，已保留预览。')
    return approval
  }, { signal, waitMs: 5 * 60_000 })
}
