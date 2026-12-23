/** Session video selection, human choices and generation consistency. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { JUBIAN_TOKEN_REF, type JubianClient, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { nativeModelSignature, resolveVideoModel, stableJson, validateVideoDuration, videoDurationRange } from '@deepseek-ai/dsh-jubian-api'
import { Remote, RemoteError, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { readFile } from 'node:fs/promises'
import { modelMethod } from './model-settings.ts'
import { resolveGenerateMethod } from './native.ts'
import { requireArguments } from './write.ts'
import { unattendedMode, videoSelectionSchema, videoSelectionStateSchema, type SessionVideoSelection,
  type VideoModelOption, type VideoModelDefault, type VideoSelectionState } from './video-session-types.ts'
export { unattendedMode } from './video-session-types.ts'

/**
 * Verify the exact saved provider model before a new charge when a worker lacks a matching conversation choice.
 * @param saved - Original storyboard or frozen preview model, including the named billing channel.
 * @param warnings - Evidence returned to the worker.
 */
export function assertSavedVideoModel(saved: Record<string, unknown>, warnings?: Set<string>): void {
  nativeModelSignature(saved)
  validateVideoDuration(text(saved.modelId), saved.duration)
  warnings?.add('无人值守沿用分镜或已冻结预览的模型、计费渠道和规格；已按该模型核对时长。')
}

/** Resolve an existing board against the current provider catalogue without choosing a deployment default.
 * @param client - Authenticated read-only provider transport.
 * @param boardId - Requested storyboard ID.
 * @returns The saved model after live pricing catalogue validation.
 */
export async function readSavedVideoModel(client: JubianClient, boardId: unknown): Promise<Record<string, unknown>> {
  const board = row((await client.request({ method: 'GET', path: `/aigc/storyboard/${String(boardId)}` })).data)
  const saved = config(board)
  if (!text(saved.modelId) || !text(saved.platformId)) throw new Error('分镜缺少已保存的模型或渠道，请补全这一张分镜。')
  const catalogue = await client.request({ method: 'GET', path: '/model/charge/getSelectList?taskType=1' })
  return { ...resolveVideoModel(catalogue.data, saved) }
}

declare module '@deepseek-ai/cordis' { interface Context { jubianVideoSelection: JubianVideoSelection } }

type Row = Record<string, unknown>
function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected video configuration object')
  return value as Row
}
function text(value: unknown): string { return typeof value === 'string' ? value : '' }
function config(board: Row): Row { return row(typeof board.modelConfig === 'string' ? JSON.parse(board.modelConfig) : board.modelConfig) }
/**
 * Parse all account video specifications without borrowing another model's limits.
 * @param data - Live taskType=1 catalogue.
 * @returns Distinct model/platform/resolution options.
 */
export function videoOptions(data: unknown): VideoModelOption[] {
  if (!Array.isArray(data)) throw new Error('Unreadable video catalogue')
  const options: VideoModelOption[] = []
  for (const value of data) {
    const model = row(value)
    const modelId = text(model.modelId)
    const platformId = text(model.platformId)
    const standardId = Number(model.id ?? model.standardId)
    if (!modelId || !platformId || !Number.isSafeInteger(standardId) || standardId < 1) throw new Error('Invalid video catalogue identity')
    if (!Array.isArray(model.videoStandards)) throw new Error('Missing video specifications')
    const standards = model.videoStandards.map(row)
    for (const resolution of new Set(standards.map(spec => text(spec.resolution)).filter(Boolean))) {
      const matches = standards.filter(spec => spec.resolution === resolution)
      const genTypes = Array.isArray(model.genTypes)
        ? [...new Set(model.genTypes.map(value => Number(row(value).type)).filter(Number.isSafeInteger))] : []
      options.push({ key: `${standardId}:${resolution}`, modelId, modelName: text(model.modelName) || modelId, platformId,
        standardId, resolution, genTypes, ratios: [...new Set(matches.map(spec => text(spec.ratio)).filter(Boolean))],
        maxDurationSeconds: videoDurationRange(modelId)?.maximum ?? null })
    }
  }
  return options
}
/**
 * Render the changing runtime-context suffix, leaving the system prompt untouched.
 * @param selection - Latest explicit session choice.
 * @returns Short model-readable operational state.
 */
export function videoSelectionContext(selection: SessionVideoSelection | null): string {
  if (selection === null) return '本会话尚未选择视频生成模型。生成前使用 jubian_video_model 询问用户选择模型和分辨率；读取项目不得代替用户选择。'
  return `本会话的视频生成设置：${selection.modelName}；分辨率 ${selection.resolution}；通道 ${selection.platformId}；modelId=${selection.modelId}；standardId=${selection.standardId}。`
    + (selection.maxDurationSeconds === null ? '本模型时长上限未知，不套用 Seedance 上限。' : `单次生成时长上限 ${selection.maxDurationSeconds} 秒；上限不代表推荐包长。`)
    + '后续生成以此会话选择为准；读取剧变项目不改变此选择，也不修改项目默认值。仅同步本次要生成的视频卡并回读，保留提示词与素材。'
    + '若原视频包超过新上限，使用 jubian_video_model 的 duration_conflict 询问用户保留模型重新拆包，或选择可容纳原包的模型；同批合并询问，不截断对白。已提交任务保持原配置。'
}
/** Host owner shared by the composer, model-facing ask tool and paid executors. */
export class JubianVideoSelection extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'systemPrompt', 'sessionProjections']
  private selection!: ProjectionHandle<VideoSelectionState>
  private readonly initializing = new WeakMap<Agent, Promise<SessionVideoSelection | null>>()
  private menus = new WeakMap<PeerScope, { options: readonly VideoModelOption[]; client: JubianClient }>()
  private menuReferences = new WeakMap<Session, {
    selection: SessionVideoSelection
    client: JubianClient
    context: string | undefined
    firstSequence: number
  }>()
  private readonly contextReviewers = new Set<{ reviewer: (agent: Agent, selection: SessionVideoSelection) => string }>()
  constructor(ctx: Context, private readonly options: {
    client: JubianClient
    ledger: JubianLedger
    enabled: boolean
    defaultModel?: Pick<VideoModelOption, 'modelId' | 'platformId' | 'resolution'>
    readOrderContext?: () => Promise<string | undefined>
  }) {
    super(ctx, 'jubianVideoSelection')
  }
  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const options = this.options
    this.selection = await ctx.sessionProjections.register<'jubianVideoSelection', VideoSelectionState>({
      key: 'jubianVideoSelection', stateSchema: videoSelectionStateSchema, init: () => ({ selection: null }),
      apply: (state, event) => {
        if (event.type === 'working-directory/change' && state.menuSession) return { selection: state.selection }
        if (event.type !== 'jubian/video-selection') return state
        const { selection, menuSession } = event.data
        const previous = state.selection
        const same = previous?.revision === selection.revision && stableJson(previous) === stableJson(selection)
        return { selection: same ? previous : selection, ...(menuSession ? { menuSession } : {}) }
      },
      onHistoryLoss: state => ({ selection: state.selection }),
      wire: { viewSchema: videoSelectionSchema, view: state => state.selection }, stateVersion: 2,
    })
    ctx.on('credentials/reference-updated', (ref) => {
      if (ref === JUBIAN_TOKEN_REF) {
        this.menus = new WeakMap()
        this.menuReferences = new WeakMap()
      }
    })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'working-directory/change') {
        this.menus = new WeakMap()
        this.menuReferences.delete(session)
      } else if (event.type === 'jubian/video-selection') {
        this.menuReferences.delete(session)
      }
    })
    ctx.effect(() => ctx.systemPrompt.context({ name: 'jubian:video-selection', order: 55,
      text: ({ agent }) => {
        if (agent === undefined || !options.enabled) return ''
        const current = this.selectionFor(agent.session)
        if (current === null && unattendedMode(ctx)) return '无人值守会话未选模型，优先读取本项目与分镜已保存的模型和渠道。'
        if (current === null && options.defaultModel) return `本会话默认视频模型为 ${options.defaultModel.modelId}，分辨率 ${options.defaultModel.resolution}。`
          + '尚未初始化时用 jubian_video_model read 核实并保存默认选择，无需重复询问；已有选择优先，读取项目不改变此选择。'
        return videoSelectionContext(current)
      } }))
    ctx.on('agent/created', ({ agent, source }) => {
      const header = agent.session.header
      if (!options.enabled || source !== 'startup' || header.origin !== 'subagent' || header.isSeeded
        || this.selectionFor(agent.session) !== null || header.parentSession === undefined) return
      const parent = ctx.sessions.get(header.parentSession)
      const inherited = parent === undefined ? null : this.selectionFor(parent)
      if (inherited !== null) this.commit(agent, inherited, 0)
    })
  }
  /**
   * Read a prepared conversation's explicit choice without loading history.
   * @param session - Conversation prepared by the Session store.
   * @returns Latest recorded choice, or null before a selection.
   */
  selectionFor(session: Session): SessionVideoSelection | null { return this.selection.stateOf(session).selection }
  /**
   * Initialize the configured default from the live catalogue once, preserving any human choice made during the read.
   * @param agent - Owning conversation.
   * @returns Existing or newly committed setting, or null when no default is configured.
   */
  async initialize(agent: Agent): Promise<SessionVideoSelection | null> {
    const current = this.selectionFor(agent.session)
    if (current || unattendedMode(this.ctx) || !this.options.enabled || !this.options.defaultModel) return current
    const pending = this.initializing.get(agent)
    if (pending) return pending
    const defaults = this.options.defaultModel
    const work = (async () => {
      const matches = (await this.catalogue()).filter(option => option.modelId === defaults.modelId
        && option.platformId === defaults.platformId && option.resolution === defaults.resolution)
      const latest = this.selectionFor(agent.session)
      if (latest || unattendedMode(this.ctx)) return latest
      const option = matches[0]
      if (matches.length !== 1 || option === undefined) {
        throw new RemoteError('jubian-video/rejected', '默认视频模型暂不可用，请在视频模型菜单中选择', {})
      }
      return this.commit(agent, option, 0)
    })()
    this.initializing.set(agent, work)
    try { return await work } finally { this.initializing.delete(agent) }
  }
  /**
   * Read whether this deployment enables conversation-owned video choices.
   * @returns Whether the composer should expose the video menu.
   */
  @Remote
  available(): boolean { return this.options.enabled }
  /**
   * Read deployment defaults without resuming an Agent or writing a selection.
   * @returns The initial model, channel and resolution, or null when not configured.
   */
  @Remote
  defaults(): VideoModelDefault | null { return this.options.defaultModel ?? null }
  /**
   * Read the live account catalogue; never writes project defaults.
   * @returns Complete model specifications.
   */
  @Remote
  async catalogue(): Promise<VideoModelOption[]> {
    const call = this.menuCall('catalogue')
    if (!call) return this.readCatalogue(this.options.client)
    const menus = this.menus
    const client = await this.options.client.snapshotCredential()
    const options = await this.readCatalogue(client)
    if (this.menuCall('catalogue') === call) menus.set(call.peer, { options, client })
    return options
  }
  private async readCatalogue(client: JubianClient): Promise<VideoModelOption[]> {
    return videoOptions((await client.request({ method: 'GET', path: '/model/charge/getSelectList?taskType=1' })).data)
  }
  private menuCall(method: 'catalogue' | 'select') {
    const call = this.ctx.invocation
    const principal: { readonly kind: string } | undefined = call?.peer.principal
    if (!call || call.signal.aborted || call.peer.signal.aborted || principal?.kind !== 'owner'
      || call.service !== 'jubianVideoSelection' || call.request.namespace !== call.service || call.request.method !== method) return
    const connection: { browserPeer: PeerScope } | undefined = this.ctx.get('connection')
    return connection?.browserPeer === call.peer ? call : undefined
  }
  /**
   * Read one conversation's durable choice.
   * @param agent - Authenticated conversation identity.
   * @returns Explicit choice or null.
   */
  @Remote
  current(agent: Agent): SessionVideoSelection | null { return this.selectionFor(agent.session) }
  /**
   * Add synchronous advice to the same logged context as each committed selection.
   * Reviewer errors produce a retry warning and never reject the selected model.
   * @param reviewer - Pure synchronous check returning additional context, or an empty string.
   * @returns Fiber-owned disposer; removed reviewers are never called by later commits.
   */
  registerContextReviewer(reviewer: (agent: Agent, selection: SessionVideoSelection) => string): () => void {
    const entry = { reviewer }
    const dispose = this.ctx.effect(() => {
      this.contextReviewers.add(entry)
      return () => { this.contextReviewers.delete(entry) }
    }, 'jubianVideoSelection.registerContextReviewer()')
    return () => { void dispose() }
  }
  /**
   * Save an exact live option with optimistic revision checking.
   * @param agent - Authenticated conversation identity.
   * @param key - Catalogue row and resolution key.
   * @param expectedRevision - Revision displayed to the user, zero before selection.
   * @returns Committed choice. A verified menu confirmation can record the source of an identical choice.
   */
  @Remote
  async select(agent: Agent, key: string, expectedRevision: number): Promise<SessionVideoSelection> {
    if (!this.available()) throw new RemoteError('jubian-video/rejected', '本部署未启用会话视频模型选择', {})
    const call = this.menuCall('select')
    const menus = this.menus
    const displayed = call && menus.get(call.peer)
    const context = displayed && this.options.readOrderContext
      ? await this.options.readOrderContext().then(value => ({ value }), () => undefined) : undefined
    const isCurrentMenu = () => call !== undefined && this.menuCall('select') === call
      && this.menus === menus && menus.get(call.peer) === displayed
    const saved = this.selection.stateOf(agent.session)
    const mayConfirm = displayed && saved.selection?.key === key && saved.menuSession !== agent.id
    const client = mayConfirm ? await this.options.client.snapshotCredential() : this.options.client
    const matches = (await this.readCatalogue(client)).filter(candidate => candidate.key === key)
    const option = matches[0]
    if (!option) throw new RemoteError('jubian-video/rejected', '所选视频模型或分辨率已不可用，请刷新目录', {})
    const shown = displayed?.options.filter(candidate => candidate.key === key)
    const explicit = call && isCurrentMenu() && call.request.args.agentId === agent.id && call.request.args.key === key
      && call.request.args.expectedRevision === expectedRevision && agent.session.header.origin !== 'subagent'
      && matches.length === 1 && shown?.length === 1 && stableJson(shown[0]) === stableJson(option)
    const confirms = explicit && mayConfirm
      && await displayed.client.sharesCredentialWith(client)
      && await client.sharesCredentialWith(this.options.client)
      && isCurrentMenu() && this.ctx.agents.get(agent.id) === agent
    const chosen = this.commit(agent, option, expectedRevision, explicit && isCurrentMenu(), confirms)
    if (explicit && displayed && context && isCurrentMenu() && this.ctx.agents.get(agent.id) === agent) {
      const previous = this.menuReferences.get(agent.session)
      const sameCredential = await displayed.client.sharesCredentialWith(this.options.client).catch(() => false)
      const keepEarlier = previous && stableJson(previous.selection) === stableJson(chosen)
        && previous.context === context.value
        && await previous.client.sharesCredentialWith(displayed.client).catch(() => false)
      const current = await this.options.readOrderContext?.().then(value => ({ value }), () => undefined)
      if (sameCredential && current && current.value === context.value && isCurrentMenu()
        && this.ctx.agents.get(agent.id) === agent && stableJson(this.selectionFor(agent.session)) === stableJson(chosen)) {
        this.menuReferences.set(agent.session, { selection: chosen, client: displayed.client, context: context.value,
          firstSequence: keepEarlier && this.menuReferences.get(agent.session) === previous ? previous.firstSequence : agent.session.seq })
      }
    }
    return chosen
  }

  /**
   * Check whether a conversation turn can refer to the Session's current operator-selected video model.
   * @param session - Session whose menu selection supplies the reference.
   * @param sequence - Conversation turn sequence to compare with the recorded menu selection.
   * @returns True when the selection was recorded by that turn and the current selection and order context still match.
   */
  async verifiedMenuReference(session: Session, sequence: number): Promise<boolean> {
    const proof = this.menuReferences.get(session)
    if (!proof || sequence < proof.firstSequence || stableJson(this.selectionFor(session)) !== stableJson(proof.selection)) return false
    const sameCredential = await proof.client.sharesCredentialWith(this.options.client).catch(() => false)
    const context = await this.options.readOrderContext?.().then(value => ({ value }), () => undefined)
    return sameCredential && !!context && context.value === proof.context && this.menuReferences.get(session) === proof
      && stableJson(this.selectionFor(session)) === stableJson(proof.selection)
  }
  private commit(agent: Agent, option: VideoModelOption, expectedRevision: number, explicit = false,
    confirms = false): SessionVideoSelection {
    const { selection: previous, menuSession } = this.selection.stateOf(agent.session)
    if ((previous?.revision ?? 0) !== expectedRevision) throw new RemoteError('jubian-video/rejected', '会话的视频模型已改变，请核对当前选择后重试', {})
    if (previous?.key === option.key && stableJson({ ...previous, revision: 0 }) === stableJson({ ...option, revision: 0 })) {
      if (confirms && menuSession !== agent.id) {
        agent.session.append('jubian/video-selection', { selection: previous, menuSession: agent.id })
      }
      return previous
    }
    const selection = { ...option, revision: expectedRevision + 1 }
    agent.session.append('jubian/video-selection', { selection, ...(explicit ? { menuSession: agent.id } : {}) })
    const context = [videoSelectionContext(selection)]
    let reviewFailed = false
    for (const entry of [...this.contextReviewers]) {
      if (!this.contextReviewers.has(entry)) continue
      try {
        const advice = entry.reviewer(agent, selection)
        if (advice !== '') context.push(advice)
      } catch (error) {
        this.ctx.logger.warn('Video selection advisory check failed: %s', String(error))
        reviewFailed = true
      }
    }
    if (reviewFailed) context.push('视频模型选择已保存；自动检查暂不可用，请重新运行 drama_shot 核对现有视频包。检查未完成不表示视频包已通过。')
    agent.inject(createUserMessage({ content: [{ type: 'text', text: context.join('\n') }],
      source: { kind: 'jubian-video-selection' } }))
    return selection
  }
  /**
   * Follow committed changes without polling or waking the dialogue model.
   * @param agent - Owning conversation.
   * @param signal - Remote stream lifetime.
   * @returns Initial choice followed by each latest committed choice.
   */
  @Remote({ mode: 'stream' })
  async *watch(agent: Agent, signal: AbortSignal): AsyncIterable<SessionVideoSelection | null> {
    await this.initialize(agent)
    let dirty = true
    let wake: (() => void) | undefined
    const notify = (): void => { dirty = true; wake?.(); wake = undefined }
    const dispose = this.ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'jubian/video-selection') notify()
    }, { global: true })
    signal.addEventListener('abort', notify)
    try {
      while (!signal.aborted) {
        if (dirty) { dirty = false; yield this.selectionFor(agent.session) }
        else await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally { dispose(); signal.removeEventListener('abort', notify) }
  }
  /**
   * Ask for an explicit model selection or resolve a duration conflict once for the affected batch.
   * @param agent - Calling conversation.
   * @param args - Human-readable reason and optional longest affected package.
   * @param signal - Tool lifetime.
   * @returns Chosen setting or instruction to retain the model and replan content.
   */
  async ask(agent: Agent, args: { reason: string; method: string; duration_seconds?: number }, signal: AbortSignal): Promise<{ action: 'replan_packages' | 'unchanged' | 'selected'; selection: SessionVideoSelection | null; paid_requests: 0; unattended?: true }> {
    const unattended = unattendedMode(this.ctx)
    const current = args.method === 'duration_conflict' || unattended ? await this.initialize(agent) : this.selectionFor(agent.session)
    if (args.duration_seconds !== undefined && (!Number.isFinite(args.duration_seconds) || args.duration_seconds <= 0)) throw new Error('duration_seconds must be positive')
    if (args.method === 'duration_conflict' && ((!current && !unattended) || args.duration_seconds === undefined)) throw new Error('Duration conflict requires a current model and longest affected package duration')
    // Unattended workers preserve their saved choice, leaving an unselected session free to use its project's verified model.
    if (unattended) return { action: args.method === 'duration_conflict' ? 'replan_packages' : 'unchanged', selection: current, paid_requests: 0, unattended: true }
    const questions = this.ctx.get('userQuestions')
    if (!questions) throw new Error('User question service unavailable')
    if (args.method === 'duration_conflict') {
      const answer = await questions.ask({ agent, signal, questions: [{ id: 'duration', question: args.reason,
        options: [{ label: '保留当前模型，重新拆包', description: '按当前模型上限保留完整台词和剧情。' },
          { label: '更换模型，保留原视频包', description: '选择能容纳当前视频包的模型与分辨率。' }] }] })
      if (answer.answers[0]?.selected[0] === '保留当前模型，重新拆包') return { action: 'replan_packages', selection: current, paid_requests: 0 }
      if (answer.answers[0]?.selected[0] !== '更换模型，保留原视频包') return { action: 'unchanged', selection: current, paid_requests: 0 }
    }
    const options = (await this.catalogue()).filter(option => args.duration_seconds === undefined
      || (option.maxDurationSeconds !== null && option.maxDurationSeconds >= args.duration_seconds))
    if (!options.length) throw new Error('No verified model can hold the requested duration; keep the model and replan the packages')
    const labels = options.map(option => `${option.modelName} · ${option.resolution} · ${option.platformId} [${option.standardId}]`)
    const answer = await questions.ask({ agent, signal, questions: [{ id: 'video-model', question: args.reason,
      options: labels.map(label => ({ label })) }] })
    const index = labels.indexOf(answer.answers[0]?.selected[0] ?? '')
    if (index < 0) return { action: 'unchanged', selection: this.selectionFor(agent.session), paid_requests: 0 }
    const chosen = options[index]
    if (!chosen) throw new Error('Selected model unavailable')
    const selection = await this.select(agent, chosen.key, current?.revision ?? 0)
    return { action: 'selected', selection, paid_requests: 0 }
  }
  /**
   * Validate the current user choice at the new paid reservation.
   * @param agent - Owning conversation.
   * @param saved - Frozen provider model configuration.
   * @param warnings - Notices returned with the original tool call.
   */
  assertCurrent(agent: Agent, saved: Record<string, unknown>, warnings?: Set<string>): void {
    const selection = this.selectionFor(agent.session)
    if (!selection || saved.modelId !== selection.modelId || saved.platformId !== selection.platformId
      || saved.resolution !== selection.resolution || Number(saved.standardId) !== selection.standardId) {
      if (!selection && unattendedMode(this.ctx)) {
        assertSavedVideoModel(saved, warnings)
        return
      }
      throw new Error('SESSION_VIDEO_SELECTION_CHANGED: 分镜或预览与当前会话模型、渠道或规格不一致。已有任务按原键查单，不重投。'
        + '仅在原项目、制作范围仍有效且未暂停时，对齐本次已授权的分镜并回读，重新 prepare_video 核对配置和费用；不复用旧预览下新单。')
    }
    if (selection.maxDurationSeconds !== null && Number(saved.duration) > selection.maxDurationSeconds) {
      throw new Error('SESSION_VIDEO_DURATION_EXCEEDED: 汇总超限视频包，用 jubian_video_model duration_conflict 询问用户')
    }
  }
  /**
   * Synchronize only an addressed board before preview; paid previews must match the current choice.
   * @param agent - Calling conversation.
   * @param args - Existing storyboard tool arguments.
   * @param warnings - Notices from using a verified saved model.
   * @returns Resolves before the normal executor may continue.
   */
  async reconcile(agent: Agent, args: Record<string, unknown>, warnings?: Set<string>): Promise<void> {
    const method = args.method === 'generate'
      ? await resolveGenerateMethod(this.options.ledger, args) : args.method
    if (method === 'legacy_replay') return
    if (method === 'prepare_video') requireArguments('jubian_storyboard', { ...args, method })
    // Original accepted/uncertain operations must remain reconcilable after a UI switch.
    const keys = method === 'submit_video_batch' && Array.isArray(args.video_previews)
      ? args.video_previews.map(item => row(item).idempotency_key) : [args.idempotency_key]
    if (String(method).startsWith('submit_video') && keys.length > 0
      && (await Promise.all(keys.map(async key => typeof key === 'string' ? await this.options.ledger.find(key) : undefined)))
        .every(record => record?.method === 'storyboard_native_submit')) return
    const unattended = unattendedMode(this.ctx)
    if (unattended && method === 'prepare_video') {
      this.assertCurrent(agent, await readSavedVideoModel(this.options.client, args.storyboard_id), warnings)
      return
    }
    const selection = unattended ? this.selectionFor(agent.session) : await this.initialize(agent)
    if (!selection && !unattended) throw new Error('SESSION_VIDEO_MODEL_REQUIRED: 请调用 jubian_video_model 让用户选择本会话的视频模型与分辨率')
    if (method === 'prepare_video' && selection) {
      const board = row((await this.options.client.request({ method: 'GET', path: `/aigc/storyboard/${String(args.storyboard_id)}` })).data)
      const before = config(board)
      const duration = Number(before.duration)
      if (selection.maxDurationSeconds !== null && duration > selection.maxDurationSeconds) throw new Error(
        `SESSION_VIDEO_DURATION_EXCEEDED: 视频卡 ${String(board.id)} 为 ${duration} 秒，当前 ${selection.modelName} 上限 ${selection.maxDurationSeconds} 秒；汇总本批超限卡后用 jubian_video_model duration_conflict 询问用户，不直接缩短时长或截断对白。`)
      if (before.modelId === selection.modelId && before.platformId === selection.platformId && before.resolution === selection.resolution
        && Number(before.standardId) === selection.standardId) return
      if (typeof args.project_dir !== 'string') throw new Error('先使用 prepare_video 同步本会话模型，再提交生成')
      const changes = { modelId: selection.modelId, platformId: selection.platformId, resolution: selection.resolution }
      // Verify the whole target specification, including its original ratio and duration, before any write.
      resolveVideoModel((await this.options.client.request({ method: 'GET', path: '/model/charge/getSelectList?taskType=1' })).data,
        { ...before, ...changes })
      const preview = await modelMethod(this.options.client, this.options.ledger, { method: 'preview', project_dir: args.project_dir,
        script_id: Number(board.scriptId), scope: 'storyboards', storyboard_ids: [Number(board.id)], changes })
      if (this.selectionFor(agent.session)?.revision !== selection.revision) throw new Error('会话模型已变化，请重新准备视频卡')
      const applied = await modelMethod(this.options.client, this.options.ledger, { method: 'apply', project_dir: args.project_dir, script_id: Number(board.scriptId), preview_path: String(preview.preview_path),
        idempotency_key: String(preview.fingerprint) })
      if (!Array.isArray(applied.items) || applied.items.some(item => row(item).status !== 'applied')) throw new Error('视频卡模型同步未确认，请回读核对；不提交生成')
      if (this.selectionFor(agent.session)?.revision !== selection.revision) throw new Error('会话模型已变化，请重新准备视频卡')
      return
    }
    const paths = method === 'submit_video_batch' && Array.isArray(args.video_previews)
      ? args.video_previews.map(item => row(item).preview_path) : [args.preview_path]
    for (const path of paths) {
      if (path === undefined && method === 'submit_video') continue
      if (typeof path !== 'string') throw new Error('Prepare a current video preview before submitting')
      const frozen = row(JSON.parse(await readFile(path, 'utf8')))
      const saved = config(row(frozen.payload))
      this.assertCurrent(agent, saved, warnings)
    }
  }
}
