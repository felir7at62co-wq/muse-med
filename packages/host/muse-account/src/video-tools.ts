/**
 * Video tools: saved video parameters, batch production confirmed once by the owner whatever it
 * costs, and the batch query. Batches run in the background and tell the confirming conversation when a shot stops them
 * and when they end, starting a turn there when none is running.
 */
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { generationRatio, MuseGenerationError } from './generation.ts'
import {
  GENERATION_RATIOS, generationFailure, generationProject, generationResult, type MuseGenerationSaver,
} from './generation-tools.ts'
import type {
  MuseGenerationModel, MuseGenerationModelFamily,
  MuseVideoBatchEdits, MuseVideoBatchId, MuseVideoBatchParams, MuseVideoBatchView, MuseVideoSettings,
  MuseVideoSettingsChoice,
} from './generation-types.ts'
import { sessionNotifier } from './session-notice.ts'
import {
  checkVideoSeconds, parseVideoBatchId, videoBatchId, videoParamsProblem, videoUnavailable, type MuseVideoBatchDraft,
  type MuseVideoBatches,
} from './video-batch.ts'

/**
 * The gateway's remark on video resolutions, listed beside the models.
 * @param listing - The gateway's video models.
 * @returns `resolution_note` when the gateway sent one.
 */
function resolutionRemark(listing: MuseGenerationModelFamily): { readonly resolution_note?: string } {
  return listing.resolution_note === undefined ? {} : { resolution_note: listing.resolution_note }
}

/** What to do when the gateway lists video models but none can be used. */
const NO_VIDEO_MODEL = 'The gateway lists video models but none can be used now; video_unavailable gives its reason. Nothing was generated or charged. Tell the person that reason as written, and do not choose or save a model until one can be used.'
/** How the agent chooses a video model and what the person hears about it. */
const CHOOSE = 'Choose the model and resolution yourself from models by each one\'s quality note, measured stats, price per second and status, and resolution_note; nothing ever switches by itself. When you use a model or resolution other than the saved one, say in your reply in one sentence which one and why.'
/** What to do when no model is saved and none was named. */
const NEEDS_MODEL = `Nothing was generated or charged: no video model is saved and none was named. ${CHOOSE} Pass the model and resolution directly in video_generate. Where supported, video_settings set can save defaults.`
/** What to do when the named or saved model or resolution cannot be used now. */
const MODEL_UNUSABLE = `Nothing was generated or charged, and nothing was tried in its place: the model or resolution cannot be used now, and reason says why. ${CHOOSE} Call again with another one, or tell the person when none fits.`
const NOT_A_BOT = 'This conversation cannot save video defaults. Pass model and resolution on each video_generate call and give every shot its duration_sec.'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * A background video batch's stop or end, told to the conversation that confirmed it; readers keep it as ordinary context.
     * @persistenceAttribution
     */
    'muse-video-batch': { readonly kind: 'muse-video-batch'; readonly form: 'notice'; readonly summary: string }
  }
}

/** The money card's answer: a yes, or why nothing was done. */
type SpendAnswer = { go: true } | { go: false; state?: string; reason: string }

/** DS Bot's `museSpend` service: `ask` always puts the question on the money card and refuses where nobody can answer. */
interface SpendAsk {
  ask(request: { exec: ToolRunContext; tool: string; reason: string; nothing: string }): Promise<SpendAnswer>
}

/** DS Bot's `museBotSettings` service: settings kept on the Bot that speaks in a Session. */
export interface MuseBotSettings {
  /**
   * @param sessionId - A Session of the Bot: its own chat or one of its group Sessions.
   * @param name - The setting.
   * @returns The saved value, or nothing for a Session of no Bot or a setting never saved.
   */
  get(sessionId: string, name: 'video'): Promise<unknown>
  /**
   * @param sessionId - A Session of the Bot.
   * @param name - The setting.
   * @param value - The value to save; a Session of no Bot is refused with `bot/not-a-bot`.
   * @returns Completion after the save.
   */
  set(sessionId: string, name: 'video', value: object): Promise<unknown>
}

const savedSettings = z.object({ model: z.string().min(1), resolution: z.string().optional(),
  ratio: generationRatio.optional(),
  seconds: z.union([z.literal('script'), z.number().positive()]), saved_at: z.string() })

/**
 * Read the original conversation defaults, with no model selection or persistence.
 * @param ctx - Scope that may contain the Bot settings provider.
 * @param exec - Conversation whose existing defaults may be read.
 * @returns Checked settings or null when unavailable.
 */
export async function savedVideoSettings(ctx: Context, exec: ToolRunContext): Promise<MuseVideoSettings | null> {
  const service = ctx.get('museBotSettings') as MuseBotSettings | undefined, sessionId = exec.agent?.session.id
  if (service === undefined || sessionId === undefined) return null
  const parsed = savedSettings.safeParse(await service.get(sessionId, 'video'))
  if (!parsed.success) return null
  const { resolution, ratio, ...rest } = parsed.data
  return { ...rest, ...(resolution === undefined ? {} : { resolution }), ...(ratio === undefined ? {} : { ratio }) }
}


/**
 * The video settings to save for a Bot, picked through `video_settings` set, a card or the Bot's details: the picked model with
 * the picked resolution, ratio and seconds. Omitted resolution and ratio stay where offered. A saved fixed length stays
 * unless explicitly replaced. An incompatible length prevents saving.
 * @param models - The gateway's video models.
 * @param before - What the Bot saved, as stored; a value that is not saved video settings keeps nothing.
 * @param choice - What was picked.
 * @returns The settings to save, with `saved_at` now.
 * @throws MuseGenerationError `invalid-input` with a sentence for the person when the gateway does not list the model, lists it
 * as unavailable, or the model does not offer a picked resolution, ratio or length.
 */
export function videoSettingsToSave(models: readonly MuseGenerationModel[], before: unknown,
  choice: MuseVideoSettingsChoice): MuseVideoSettings {
  const ratio = choice.ratio === undefined ? undefined : GENERATION_RATIOS.find(value => value === choice.ratio)
  if (choice.ratio !== undefined && ratio === undefined) {
    throw new MuseGenerationError('invalid-input', `画幅只能是 ${GENERATION_RATIOS.join('、')}。`)
  }
  const chosen = models.find(entry => entry.id === choice.model)
  const problem = videoParamsProblem(models, { model: choice.model, resolution: choice.resolution ?? null, ratio: ratio ?? null })
  if (chosen === undefined || problem !== undefined) throw new MuseGenerationError('invalid-input', problem)
  const parsed = savedSettings.safeParse(before), kept = parsed.success ? parsed.data : undefined
  const offers = (value: string | undefined, choices: readonly string[] | undefined): value is string =>
    value !== undefined && (choices === undefined || choices.includes(value))
  const keptResolution = kept?.resolution, keptRatio = kept?.ratio
  const resolution = choice.resolution ?? (offers(keptResolution, chosen.resolutions) ? keptResolution : undefined)
  const savedRatio = ratio ?? (offers(keptRatio, chosen.ratios) ? keptRatio : undefined)
  const seconds = choice.seconds ?? kept?.seconds ?? 'script'
  if (seconds !== 'script') checkVideoSeconds(chosen.id, chosen.durations, seconds, choice.seconds === undefined ? '已存设置' : '所选时长')
  return { model: choice.model, ...(resolution === undefined ? {} : { resolution }),
    ...(savedRatio === undefined ? {} : { ratio: savedRatio }), seconds, saved_at: new Date().toISOString() }
}
const STARTED = 'The batch runs in the background; nothing more is asked unless it stops. A notice with the reason, cost and next steps comes to this conversation when the batch ends or stops, and at once when a failed or uncertain shot or the spending line stops it while other shots are still being made. A notice starts a turn here if none is running: tell the person then, without waiting for their next message. Do not poll; to answer the person in between, read video_batch get (with episode for each shot\'s job_id and result refs). generation_job get with the original job_id reads its failure facts and charge evidence; video_project list clip can read authorized input versions. generation_job save with a shot\'s job_id saves its clip.'
const UNGUARDED = 'This batch is unpriced (未定价), so spending never stops it: only a failed or uncertain shot, or a stop, does. Tell the person.'
/** What is left after the person did not confirm a start or resume. */
const NOT_CONFIRMED = {
  fresh: 'Nothing was submitted or charged, and no batch was kept. Call again with the same arguments once the person agrees.',
  awaiting: 'Nothing was submitted or charged; the awaiting batch is kept, so call video_generate with its batch_id once the person agrees.',
  resume: 'Nothing was submitted or charged; the batch stays as it was. Call video_batch resume again once the person agrees.',
} as const
const STOPPED = 'Nothing more is submitted. Shots already submitted are followed to their end; then a notice comes to this conversation and starts a turn here if none is running.'

/**
 * Guidance for a result, with what to tell the person about uncertain shots when the batch has any.
 * @param view - The batch the result shows.
 * @param base - Guidance the result gives in any case.
 * @returns A `guidance` field, or nothing when there is nothing to say.
 */
function guidance(view: MuseVideoBatchView, base?: string): { guidance?: string } {
  const count = view.totals.possibly_charged
  const uncertain = count === 0 ? undefined
    : `${count} uncertain shot(s) may already have been charged (possibly_charged: true); their result is not known yet. They are only read back, never resubmitted: on video_batch resume the original key and inputs are used only to look up the gateway receipt; a missing receipt is not a new submission and does not establish whether the supplier charged. If a receipt exists its original job is followed. Tell the person this plainly.`
  const text = [base, uncertain].filter(part => part !== undefined).join(' ')
  return text === '' ? {} : { guidance: text }
}

/** A batch notice as the logged message the conversation reads at its next step. */
function noticeMessage(text: string, summary: string) {
  return createUserMessage({ content: [{ type: 'text', text }],
    source: { kind: 'muse-video-batch', form: 'notice', summary: boundContextSummary(summary) } })
}

/**
 * Build the delivery of a video batch notice to the confirming conversation through {@link sessionNotifier}.
 * @param ctx - Plugin scope; `agents` and `sessionController` are read when a notice is sent.
 * @returns The delivery, resolving whether the conversation received the notice.
 */
export function videoBatchNotifier(ctx: Context): (sessionId: string, text: string, summary: string) => Promise<boolean> {
  return sessionNotifier(ctx, noticeMessage)
}

/**
 * Tell each conversation about its batches that a Host stop interrupted, when it is opened, and now for conversations
 * already open. The notice steers the conversation like {@link videoBatchNotifier}'s.
 * @param ctx - Plugin scope; the listener is removed with it, and `agents` is read for conversations already open.
 * @param batches - The Host's video batches, loaded.
 * @returns Completion after conversations already open were told.
 */
export async function tellInterruptedVideoBatches(ctx: Context, batches: MuseVideoBatches): Promise<void> {
  ctx.on('agent/created', async ({ agent }) => {
    await batches.noticeInterrupted((sessionId, text, summary) => {
      if (sessionId !== agent.session.id) return false
      agent.steer(noticeMessage(text, summary))
      return true
    })
  })
  await batches.noticeInterrupted((sessionId, text, summary) => {
    const agent = ctx.get('agents')?.get(SessionId(sessionId))
    if (agent === undefined) return false
    agent.steer(noticeMessage(text, summary))
    return true
  })
}

const episodeName = (label: string): string => /^\d+$/u.test(label) ? `第 ${label} 集` : label
const minutes = (seconds: number): string => {
  const whole = Math.round(seconds)
  return whole < 60 ? `${whole} 秒` : `${Math.floor(whole / 60)} 分 ${whole % 60} 秒`
}
const money = (fen: number | null): string => fen === null ? '未定价' : `¥${(fen / 100).toFixed(2)}`
const paramsLine = (params: MuseVideoBatchParams): string => [params.model, params.resolution, params.ratio]
  .filter(part => part !== null).join(' · ')

/** What failed shots submitted again cost before and will cost now. */
const retriedCost = (pending: MuseVideoBatchDraft['pending']): string => pending.retried_earlier_fen === 0
  ? `这次重出 ${money(pending.retried_fen)}`
  : `上次已扣 ¥${(pending.retried_earlier_fen / 100).toFixed(2)}，这次重出再扣 ${money(pending.retried_fen)}`

/** Portraits a money card names one by one; the rest share one line. */
const PORTRAIT_LINES = 5

/** The money card's text for starting or resuming a batch, in at most 40 lines. */
function confirmation(draft: MuseVideoBatchDraft, resume: boolean): string {
  const { view, pending } = draft
  const labels = pending.episodes.map(episode => episode.episode)
  const first = labels[0] ?? '', last = labels.at(-1) ?? ''
  const range = labels.length <= 1 ? episodeName(first)
    : /^\d+$/u.test(first) && /^\d+$/u.test(last) ? `第 ${first}–${last} 集` : `${first}–${last}`
  // Each portrait that falls back to its original image gets a line, taken from the episode lines so the card keeps 40 lines.
  const fallback = pending.portrait_fallback.slice(0, PORTRAIT_LINES).map(entry =>
    `人像 ${entry.char_id}（${episodeName(entry.episode)}「${entry.shot}」${entry.shots === 1 ? '' : `等 ${entry.shots} 镜`}用到）：${entry.text}`)
  if (pending.portrait_fallback.length > PORTRAIT_LINES) fallback.push(`…（还有 ${pending.portrait_fallback.length - PORTRAIT_LINES} 个人像入库没通过，同样改用原图）`)
  const episodes = 30 - fallback.length
  const lines = [
    `${resume ? '续出确认' : '出片确认'} · ${view.project ?? '未命名项目'}`,
    ...(resume ? [`批次 ${view.batch_id} 接着出${pending.retried === 0 ? '' : `，其中 ${pending.retried} 个镜头是重出失败的（${retriedCost(pending)}）`}`] : []),
    `${range}（${labels.length} 集）· 镜头 ${pending.shots} 个 · 总时长 ${minutes(pending.seconds)}`,
    ...(resume ? [draft.changes.length === 0 ? '改动 参数不变' : `改动 ${draft.changes.join('；')}`] : []),
    `参数 ${paramsLine(view.params)}`,
    pending.estimate_fen === null ? '未定价：这一批没有超支保护线，只在镜头出错或叫停时停'
      : `报价 ${money(pending.estimate_fen)} · 花费上限 ${money(pending.cap_fen)}`,
    ...(pending.read_back === 0 ? [] : [`另有 ${pending.read_back} 镜上次结果不确定：只按原编号和输入查网关收据；查不到仍不确定，不会因此新建任务。`
      + `原报价 ${money(pending.read_back_fen)} 已计入花费上限，供应商实扣待核`]),
    ...fallback,
    ...pending.episodes.slice(0, episodes).map(episode =>
      `${episodeName(episode.episode)} ${episode.shots} 镜 ${minutes(episode.seconds)} ${money(episode.estimate_fen)}`),
    ...(pending.episodes.length > episodes ? [`…（还有 ${pending.episodes.length - episodes} 集）`] : []),
  ]
  return lines.join('\n')
}

/**
 * A view for a tool result: episodes with every shot done, or none started, are named in `done_episodes` and
 * `waiting_episodes` instead of a row each, unless every row is asked for.
 */
function brief(view: MuseVideoBatchView, all: boolean): object {
  if (all) return view
  const done = view.episodes.filter(row => row.done === row.shots), waiting = view.episodes.filter(row => row.queued === row.shots)
  return { ...view, episodes: view.episodes.filter(row => row.done !== row.shots && row.queued !== row.shots),
    ...(done.length === 0 ? {} : { done_episodes: done.map(row => row.episode) }),
    ...(waiting.length === 0 ? {} : { waiting_episodes: waiting.map(row => row.episode) }) }
}

/** A label as one file or folder name: characters no file system takes become `_`, and at most 60 remain. */
function fileName(label: string): string {
  const name = Array.from(label.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_').trim().replace(/[. ]+$/u, '')).slice(0, 60).join('')
  return name === '' || name === '.' || name === '..' ? '_' : name
}
const episodeFolder = (label: string): string => fileName(/^\d+$/u.test(label) ? `第${label}集` : label)
const shotFile = (label: string): string => fileName(/^\d+$/u.test(label) ? label.padStart(3, '0') : label)
/** Save failures that are about the folder, the file policy or the login, not one shot; they end a batch save. */
const FATAL_SAVE = new Set(['read-only', 'sandbox-unavailable', 'invalid-input', 'sign-in-required'])

/** Batch limits the video tools name to the model; the batch store enforces them. */
export interface MuseVideoToolOptions {
  /** Most episodes in one batch. */
  readonly maxEpisodes: number
  /** Most shots in one batch. */
  readonly maxShots: number
}

/**
 * Register `video_settings`, `video_generate` and `video_batch` on the current scope. `video_generate` and `video_batch`
 * are named to the money card by the generation tools' registration.
 * @param ctx - Tool scope; `museBotSettings`, `museSpend` and `approval` are read when a call needs them.
 * @param batches - The Host's video batches.
 * @param options - Tool limits.
 * @param save - The generation tools' save, used to save a whole batch; without it `video_batch` save is refused.
 */
export function mountMuseVideoTools(ctx: Context, batches: MuseVideoBatches, options: MuseVideoToolOptions,
  save: MuseGenerationSaver | undefined): void {
  let login = new AbortController()
  ctx.on('muse-account/session-changed', () => {
    const previous = login
    login = new AbortController()
    previous.abort()
  })

  /**
   * The model and resolution a new batch is made on: the ones named in the call, else the Bot's saved ones. Without a model,
   * or with one the gateway cannot take now, the call stops with the models, their quality notes and prices; nothing is
   * ever tried in their place.
   */
  async function chosenFor(exec: ToolRunContext, named: { model?: string | undefined; resolution?: string | undefined },
    defaults: MuseVideoSettings | null): Promise<{ model: string; resolution: string | null } | { stop: JsonValue }> {
    const model = named.model ?? defaults?.model
    const listing = await batches.listing(exec.signal), listed = listing.models, closed = videoUnavailable(listed)
    const remark = resolutionRemark(listing)
    if (model === undefined) {
      return { stop: generationResult({ state: 'needs-model', models: listed, ...remark, ...closed,
        guidance: closed.video_unavailable === undefined ? NEEDS_MODEL : NO_VIDEO_MODEL }) }
    }
    const resolution = named.resolution ?? defaults?.resolution ?? null
    const problem = videoParamsProblem(listed, { model, resolution, ratio: null })
    if (problem === undefined) return { model, resolution }
    return { stop: generationResult({ state: 'model-unusable', reason: problem, model, ...(resolution === null ? {} : { resolution }),
      models: listed, ...remark, ...closed, guidance: closed.video_unavailable === undefined ? MODEL_UNUSABLE : NO_VIDEO_MODEL }) }
  }

  /** Require one payment approval for this batch or resume, using native approval when DS Bot is absent. */
  async function ask(exec: ToolRunContext, reason: string): Promise<{ go: true } | { go: false; reason: string }> {
    const gate = ctx.get('museSpend') as SpendAsk | undefined
    if (gate !== undefined) {
      const answer = await gate.ask({ exec, tool: exec.name, reason, nothing: '没有提交' })
      return answer.go ? { go: true } : { go: false, reason: answer.reason }
    }
    const approval = ctx.get('approval')
    const allowed = approval !== undefined && exec.agent !== undefined && await approval.requestMoney({
      agent: exec.agent, callId: exec.callId, toolName: exec.name, reason, signal: exec.signal }) === 'allowed-once'
    return allowed ? { go: true } : { go: false, reason: '这一批没有得到确认，没有提交。' }
  }

  /** Ask for a draft with pending shots, then start it; a draft with nothing to submit only follows its in-flight shots. */
  async function confirmAndStart(exec: ToolRunContext, draft: MuseVideoBatchDraft, resume: boolean,
    owner: AbortSignal): Promise<JsonValue> {
    if (draft.needsFolder && draft.record.cwd === null && exec.agent?.session.header.cwd === undefined) {
      throw new MuseGenerationError('invalid-input', '需要在一个有工作目录的对话里使用本机文件。')
    }
    const refused = (reason: string) => generationResult({ state: 'not-confirmed', reason,
      guidance: resume ? NOT_CONFIRMED.resume : draft.base === undefined ? NOT_CONFIRMED.fresh : NOT_CONFIRMED.awaiting })
    const signal = AbortSignal.any([exec.signal, owner])
    try {
      signal.throwIfAborted()
      if (draft.pending.shots > 0 || draft.pending.read_back > 0) {
        const answer = await ask(exec, confirmation(draft, resume))
        if (!answer.go) return refused(answer.reason)
        signal.throwIfAborted()
      }
      const view = await batches.start(draft, { sessionId: exec.agent?.session.id, cwd: exec.agent?.session.header.cwd }, signal)
      return generationResult({ state: resume ? 'resumed' : 'started', batch_id: view.batch_id, view: brief(view, false),
        ...guidance(view, view.estimate.guard === 'off-unpriced' ? `${STARTED} ${UNGUARDED}` : STARTED) })
    } catch (error) {
      exec.signal.throwIfAborted()
      if (owner.aborted && error === owner.reason) return refused('Muse 登录已变更，这次确认已失效，没有提交。')
      throw error
    }
  }

  /** Save every done shot of a batch, or of one episode, as `<dir>/<project>/<episode>/<shot>.<ext>`; shots not done are skipped. */
  async function saveBatch(exec: ToolRunContext, batchId: MuseVideoBatchId, only: string | undefined,
    dir: string | undefined): Promise<JsonValue> {
    if (save === undefined) throw new MuseGenerationError('unavailable')
    const view = batches.view(batchId)
    const labels = only === undefined ? view.episodes.map(row => row.episode) : [only]
    const top = fileName(view.project ?? view.batch_id)
    let written = 0, already = 0, skipped = 0, failed = 0
    const episodes: object[] = []
    for (const label of labels) {
      const shots = batches.view(batchId, label).shots ?? []
      const folder = [top, episodeFolder(label)], problems: Array<{ shot: string; code: string }> = []
      let where: string | undefined
      for (const shot of shots) {
        if (shot.state !== 'done' || shot.job_id === undefined) { skipped += 1; continue }
        try {
          const outcome = await save(exec, { job_id: shot.job_id, folder, stem: shotFile(shot.shot),
            ...(dir === undefined ? {} : { dir }) })
          for (const file of outcome.files) {
            if ('path' in file) { written += 1; where ??= dirname(file.path) }
            else if (file.code === 'exists') already += 1
            else { failed += 1; problems.push({ shot: shot.shot, code: file.code }) }
          }
        } catch (error) {
          exec.signal.throwIfAborted()
          const { code } = generationFailure(error)
          if (FATAL_SAVE.has(code)) throw error
          failed += 1
          problems.push({ shot: shot.shot, code })
        }
      }
      episodes.push({ episode: label, ...(where === undefined ? {} : { folder: where }),
        ...(problems.length === 0 ? {} : { failed: problems }) })
    }
    const parts = [`存好 ${written} 个文件`, already === 0 ? '' : `${already} 个之前已存过`, skipped === 0 ? '' : `${skipped} 镜还没出完，没存`,
      failed === 0 ? '' : `${failed} 个没存成`].filter(part => part !== '')
    return generationResult({ state: failed === 0 ? 'saved' : written === 0 && already === 0 ? 'failed' : 'partial', batch_id: batchId,
      summary: parts.join('；'), episodes,
      guidance: 'Each episode folder, relative to the working folder, holds one file per done shot, named after the shot. Shots not done yet were skipped: save again after they finish; files already there are never replaced and count as saved before. A failed shot can be saved again; gone means its stored result expired.' })
  }

  const outputSpec = { schema: { type: 'json' }, render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }] } as const
  const ratio = { type: 'string', enum: [...GENERATION_RATIOS], description: 'Aspect ratio; a model may support only some ratios.' } as const
  const model = { type: 'string', description: 'Exact video model ID from video_settings, chosen by its quality note, price and status; omitted, the saved model if available. Always used as named, never switched.' } as const
  const resolution = { type: 'string', description: 'For example 480p, 720p or 1080p; omitted, the saved resolution, else the model\'s default.' } as const
  const batchIdParam = { type: 'string', description: 'Batch ID returned by video_generate.' } as const
  const edits = (args: MuseVideoBatchEdits): MuseVideoBatchEdits => ({
    ...(args.model === undefined ? {} : { model: args.model }), ...(args.resolution === undefined ? {} : { resolution: args.resolution }),
    ...(args.ratio === undefined ? {} : { ratio: args.ratio }),
    ...(args.from_episode === undefined ? {} : { from_episode: args.from_episode }),
    ...(args.to_episode === undefined ? {} : { to_episode: args.to_episode }) })

  ctx.tools.register(defineTool({
    name: 'video_settings', deferLoading: true,
    description: 'Read video models and defaults. Saving defaults is only available in sessions that support it. Otherwise pass the settings directly in video_generate. Each model\'s capabilities lists this gateway\'s reference limits, first-frame rule, sound, output count and request defaults; absent means unknown. get returns the saved settings (null until saved) and the gateway\'s video models, each with its quality note (how its results compare with the other models\'), stats (what the gateway measured from its own finished jobs over the last 30 days: jobs, failures, content refusals and average cost; with enough false there are too few jobs to go by), price per second, status, resolutions, ratios and durations (every supported whole number of seconds), and the gateway\'s note, such as stricter review of real faces; resolution_note is the gateway\'s word on resolutions. set saves the default model, which is required, with resolution, ratio and seconds ("script" for per-shot choices or a fixed value from durations). Omitted fields keep supported defaults. An incompatible saved length needs a new explicit choice. Save the person\'s choice, or your own when you settle on a model for this project, chosen by quality note, stats, price and status, and say in your reply in one sentence which one and why. Nothing is generated or charged.',
    parameters: {
      action: { type: 'string', enum: ['get', 'set'], required: true },
      model, resolution, ratio,
      seconds: { oneOf: [{ type: 'string', enum: ['script'] }, { type: 'number' }], description: '"script" for individual shots or a whole number of seconds listed in the selected model\'s durations.' },
    },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: args.action === 'set' ? `Video settings: ${args.model ?? ''}` : 'Video settings',
      kind: args.action === 'set' ? 'edit' : 'read' }),
    async execute(args, exec) {
      try {
        if (args.action === 'get') {
          const listing = await batches.listing(exec.signal), closed = videoUnavailable(listing.models)
          return generationResult({ state: 'ok', settings: await savedVideoSettings(ctx, exec), models: listing.models, ...resolutionRemark(listing), ...closed,
            ...(closed.video_unavailable === undefined ? {} : { guidance: NO_VIDEO_MODEL }) })
        }
        const service = ctx.get('museBotSettings') as MuseBotSettings | undefined, sessionId = exec.agent?.session.id
        if (service === undefined || sessionId === undefined) return generationResult({ state: 'failed', code: 'not-a-bot', guidance: NOT_A_BOT })
        if (args.model === undefined) throw new MuseGenerationError('invalid-input', 'set 需要 model。')
        const next = videoSettingsToSave(await batches.models(exec.signal), await service.get(sessionId, 'video'), {
          model: args.model, ...(args.resolution === undefined ? {} : { resolution: args.resolution }),
          ...(args.ratio === undefined ? {} : { ratio: args.ratio }), ...(args.seconds === undefined ? {} : { seconds: args.seconds }) })
        try { await service.set(sessionId, 'video', next) }
        catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'bot/not-a-bot') {
            return generationResult({ state: 'failed', code: 'not-a-bot', guidance: NOT_A_BOT })
          }
          throw error
        }
        return generationResult({ state: 'saved', settings: next })
      } catch (error) { exec.signal.throwIfAborted(); return generationResult(generationFailure(error, 'video')) }
    },
  }))

  const refs = { type: 'array', items: { type: 'string' }, description: 'References for the shot: each on-screen character\'s portrait from muse_asset_manifest (portrait:c_…, the character\'s asset image, face close-up on the left and full-body three views on the right, registered with 剧变 so a real-looking face passes review) and the scene image as result refs; not the previous shot\'s last frame.' } as const
  const files = { type: 'array', items: { type: 'string' }, description: 'Image files in the working folder used as references, such as a scene image without a result ref.' } as const

  ctx.tools.register(defineTool({
    name: 'video_generate', deferLoading: true,
    description: `Produce video shots for one or more episodes as one batch, charged to the signed-in person. When the person asks for video, call without quote. The tool requests confirmation of the model, resolution and price. Before calling, briefly tell the person what they will be asked to confirm, including the price if known. Saved video settings apply when available; model, resolution and ratio override them for this batch only. The model and resolution are your choice: video_settings lists each model's quality note, price per second and status, so choose by them; when you use a model or resolution other than the saved one, say in your reply in one sentence which one and why. A model is always used as named and never switched by itself: without a saved or named model, or with one the gateway cannot take now, nothing is generated or charged and the result lists the models for you to choose. video_settings get lists every supported whole number of seconds in each model's durations. Each shot uses the selected duration_sec or, if omitted, the saved fixed seconds. Source footage and edit timing can be fractional. Unsupported lengths stop the batch before pricing. For each shot, give in refs each on-screen character's portrait from muse_asset_manifest (its asset image, registered so a real-looking face passes 剧变's review) and the scene image; a portrait whose registration failed falls back to its original image, and the confirmation explains this fallback. The model's multimodal references already hold the opening and ending, so do not pass the previous shot's last frame or use a first frame. quote:true saves the plan with the gateway's estimate as an awaiting batch and returns its batch_id; nothing is asked, uploaded or charged. Without quote, or with batch_id of an awaiting batch (optionally with model, resolution, ratio, from_episode and to_episode), the person confirms the whole batch once whatever it costs; the batch then runs in the background. Use quote:true only when the person asks for the price alone. A batch holds at most ${options.maxEpisodes} episodes and ${options.maxShots} shots. Any failed or uncertain shot stops further submissions, and so does spending past the confirmed cap.`,
    parameters: {
      batch_key: { type: 'string', description: 'Optional stable key of 1–40 letters, digits, - or _. In this conversation the same key always names the same batch, so a repeated call never starts a second one.' },
      batch_id: { type: 'string', description: 'An awaiting batch from quote:true to start instead of episodes.' },
      quote: { type: 'boolean', description: 'Plan and price only, saved as an awaiting batch; only when the person asks for the price alone.' },
      project: { type: 'string', description: 'Drama title recorded with the jobs, written the same way every time for one drama. Omission records no project.' },
      episodes: { type: 'array', description: 'Episodes in production order; a single clip is one episode with one shot.', items: {
        type: 'object', additionalProperties: false, properties: {
          episode: { type: 'string', required: true, description: 'Episode label, at most 20 characters, unique in the batch.' },
          shots: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            shot: { type: 'string', required: true, description: 'Shot label, at most 40 characters.' },
            prompt: { type: 'string', required: true },
            refs, files,
            first_frame: { type: 'string', description: 'Result ref of a first frame. Usually not used: the multimodal references already hold the opening and ending.' },
            first_frame_file: { type: 'string', description: 'Image file in the working folder used as a first frame. Usually not used, as for first_frame.' },
            duration_sec: { type: 'number', description: 'Generated length in whole seconds from the selected model\'s durations in video_settings get. Omission uses a saved fixed length.' },
            clip: { type: 'object', additionalProperties: false, description: 'Video project shots this video lands on (ids from video_project); the gateway records the clip and its trace with the job.', properties: {
              project_id: { type: 'string', required: true }, episode_id: { type: 'string', required: true },
              shot_ids: { type: 'array', required: true, items: { type: 'string' }, description: 'Adjacent shots of the episode.' },
              replaces: { type: 'string', description: 'The clip this video regenerates.' },
              ask: { type: 'string', description: 'The quoted shot and the requested change.' },
            } },
          } } },
        } } },
      model, resolution, ratio,
      from_episode: { type: 'string', description: 'With batch_id: first episode label to produce.' },
      to_episode: { type: 'string', description: 'With batch_id: last episode label to produce.' },
    },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', kind: 'execute',
      title: args.batch_id ?? `${args.episodes?.length ?? 0} episode(s)${args.quote === true ? ' (quote)' : ''}` }),
    async execute(args, exec) {
      try {
        const sessionId = exec.agent?.session.id, owner = login.signal
        if (args.batch_id !== undefined) {
          if (args.episodes !== undefined || args.quote === true || args.batch_key !== undefined) {
            throw new MuseGenerationError('invalid-input', 'batch_id 开始一批已报价的批次，不能同时给 episodes、quote 或 batch_key。')
          }
          return await confirmAndStart(exec, await batches.edit(parseVideoBatchId(args.batch_id), edits(args), exec.signal), false, owner)
        }
        if (args.episodes === undefined) throw new MuseGenerationError('invalid-input', '要给 episodes，或者给已报价批次的 batch_id。')
        if (args.from_episode !== undefined || args.to_episode !== undefined) {
          throw new MuseGenerationError('invalid-input', 'from_episode 和 to_episode 只在给 batch_id 时用。')
        }
        if (args.batch_key !== undefined && !/^[A-Za-z0-9_-]{1,40}$/u.test(args.batch_key)) {
          throw new MuseGenerationError('invalid-input', 'batch_key 是 1–40 个字母、数字、- 或 _。')
        }
        const defaults = await savedVideoSettings(ctx, exec)
        const chosen = await chosenFor(exec, args, defaults)
        if ('stop' in chosen) return chosen.stop
        const params: MuseVideoBatchParams = { ...chosen, ratio: args.ratio ?? defaults?.ratio ?? null }
        const project = generationProject(args.project).project ?? null
        const draft = await batches.plan({ batchId: videoBatchId(sessionId, args.batch_key), project, params,
          seconds: defaults?.seconds ?? 'script', episodes: args.episodes }, exec.signal)
        if (args.quote === true) {
          const view = await batches.quote(draft)
          return generationResult({ state: 'quoted', batch_id: view.batch_id, view,
            guidance: 'Nothing was asked, uploaded or charged. Show the person the plan and price. To produce it, call video_generate with this batch_id, adding model, resolution, ratio, from_episode or to_episode only for what changed. The tool will request confirmation once for the batch at the updated price.' })
        }
        return await confirmAndStart(exec, draft, false, owner)
      } catch (error) { exec.signal.throwIfAborted(); return generationResult(generationFailure(error, 'video')) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_batch', deferLoading: true,
    description: 'Follow and steer video batches. get reads one batch: state, parameters, per-episode shot counts by progress, seconds, estimate and spending, and why it stopped (with the gateway\'s sentence and any other models offered with their quality notes and prices); with episode it lists that episode\'s shots with job_id, result refs, cost, the supplier\'s progress while a shot runs, and the times of its latest request (sent_at and accepted_at on this computer, the gateway\'s job_started_at and job_finished_at, ended_at when this computer read the end). run_started_at is when the latest start or resume ran the batch. An uncertain shot is marked possibly_charged: it may already have been charged although its result is not known. Results name episodes with every shot done or none started in done_episodes and waiting_episodes instead of a row each; all_episodes lists every row. list shows this computer\'s batches, newest first, with other models named by ID. stop ends submitting (shots already submitted are followed to their end) or drops an awaiting batch. resume continues all remaining eligible shots of a stopped or interrupted batch; it cannot select individual shots. Shots never submitted and known failed shots can be submitted after confirmation; an unknown admission, missing legacy evidence or an output-storage failure must be checked first. An uncertain shot is looked up with receipt_only under its original key and inputs; a missing receipt never admits a new job. model, resolution and ratio change the remaining shots; a model is never switched by itself, so after a failure choosing another one by its quality note, price and status is yours, and your reply says in one sentence which one and why. Before resume, explain what remains and the estimated cost if known. The tool requests confirmation once for the remaining submissions or receipt checks. save downloads every done shot, or one episode\'s, into <dir>/<project>/<episode>/<shot>.<ext> in the working folder, skipping shots not done and never replacing a file; nothing else here is a file.',
    parameters: {
      action: { type: 'string', enum: ['get', 'list', 'stop', 'resume', 'save'], required: true },
      batch_id: batchIdParam,
      episode: { type: 'string', description: 'get: episode label whose shots are listed. save: the one episode to save.' },
      all_episodes: { type: 'boolean', description: 'get: one row for every episode, done and waiting ones included.' },
      dir: { type: 'string', description: 'save: folder in the working folder to save under; the generation default when omitted.' },
      model, resolution, ratio,
    },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: args.batch_id ?? 'video batches',
      kind: args.action === 'stop' || args.action === 'resume' ? 'execute' : args.action === 'save' ? 'edit' : 'read' }),
    async execute(args, exec) {
      try {
        if (args.action === 'list') {
          // Other models offered at a stop are named by ID here; video_batch get gives their prices.
          return generationResult({ state: 'ok', batches: batches.list().map(row => row.stop?.alternatives === undefined ? row
            : { ...row, stop: { ...row.stop, alternatives: row.stop.alternatives.map(model => model.id) } }) })
        }
        if (args.batch_id === undefined) throw new MuseGenerationError('invalid-input', `${args.action} 需要 batch_id。`)
        const id = parseVideoBatchId(args.batch_id)
        switch (args.action) {
          case 'get': {
            const view = batches.view(id, args.episode)
            return generationResult({ state: 'ok', view: brief(view, args.all_episodes === true), ...guidance(view) })
          }
          case 'stop': {
            const stopped = await batches.stop(id)
            return generationResult(stopped === 'dropped' ? { state: 'dropped', batch_id: id }
              : { state: 'ok', view: brief(stopped, false), ...guidance(stopped, STOPPED) })
          }
          case 'save': return await saveBatch(exec, id, args.episode, args.dir)
          case 'resume': {
            const owner = login.signal
            return await confirmAndStart(exec, await batches.replan(id, edits(args), exec.signal), true, owner)
          }
        }
      } catch (error) { exec.signal.throwIfAborted(); return generationResult(generationFailure(error, 'video')) }
    },
  }))
}
