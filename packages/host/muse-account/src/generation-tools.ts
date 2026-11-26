/** Paid generation tools relayed by the Muse gateway, with the owner's spending rule and fixed failure guidance. */
import { createHash } from 'node:crypto'
import { createReadStream, openAsBlob } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { MuseGenerationError, type MuseGenerationClient } from './generation.ts'
import type {
  MuseGenerationJobId, MuseGenerationKind, MuseGenerationListQuery, MuseGenerationMediaType, MuseGenerationQuote,
  MuseGenerationRatio, MuseGenerationReceipt, MuseGenerationRef, MuseGenerationRequestId, MuseGenerationRequests,
} from './generation-types.ts'

/** Tools that spend money; each asks on the owner's card under every permission mode. */
export const MUSE_GENERATION_PAID_TOOLS = ['image_generate', 'video_generate', 'video_upscale', 'subtitle_erase'] as const

const RATIOS: readonly MuseGenerationRatio[] = ['1:1', '2:3', '3:2', '3:4', '4:3', '7:10', '9:16', '16:9', '21:9']
const STATES = ['queued', 'running', 'done', 'failed', 'canceled', 'uncertain'] as const
const KINDS = ['image', 'video', 'upscale', 'erase'] as const
const MIME: Readonly<Record<string, { kind: MuseGenerationMediaType; mime: string }>> = {
  '.png': { kind: 'image', mime: 'image/png' }, '.jpg': { kind: 'image', mime: 'image/jpeg' }, '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.webp': { kind: 'image', mime: 'image/webp' }, '.mp4': { kind: 'video', mime: 'video/mp4' }, '.mov': { kind: 'video', mime: 'video/quicktime' },
  '.webm': { kind: 'video', mime: 'video/webm' },
}
const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

/** The spending rule's answer: `asked` is true when the owner confirmed on the money card. */
type SpendAnswer = { go: true; asked?: boolean } | { go: false; reason: string; state?: string }

/** The Host's spending rule (DS Bot's `museSpend` service): below the owner's limit it goes ahead unasked. */
interface SpendGate {
  confirm(request: { exec: ToolRunContext; kind: 'spend'; tool: string; reason: string; fen: number | undefined; nothing: string }): Promise<SpendAnswer>
}

/** Limits and defaults chosen by the product configuration. */
export interface MuseGenerationToolOptions {
  /** Most items one image or video call may submit. */
  readonly maxItems: number
  /** Submissions, quotes and uploads in flight at once for one call. */
  readonly concurrency: number
}

/** A tool's refusal or partial failure, without response bodies, links or credentials. */
function failed(error: unknown) {
  const code = error instanceof MuseGenerationError ? error.code : 'unavailable'
  const reason = error instanceof MuseGenerationError ? error.reason : undefined
  const guidance = code === 'quota-exhausted' ? 'This person\'s generation quota is used up. Nothing was submitted. An administrator can add quota in the web console.'
    : code === 'upstream-unavailable' ? 'The supplier is temporarily unavailable; this is not the person\'s quota. Nothing was submitted.'
      : code === 'uncertain' ? 'Acceptance is unknown. Call again with the same request_id and identical arguments to read the original receipt; never use a new request_id for the same work.'
        : code === 'request-conflict' ? 'This request_id was already used with different arguments. Read the original job or choose a new request_id for new work.'
          : code === 'sign-in-required' ? 'The Muse login is missing or expired. Ask the person to sign in again.'
            : code === 'rate-limited' ? 'The gateway asked to wait before the next request.'
              : 'The operation did not complete. Report this code without inventing a result.'
  return { state: 'failed' as const, code, ...(reason === undefined ? {} : { reason }),
    ...(error instanceof MuseGenerationError && error.retryAfter !== undefined ? { retryAfter: error.retryAfter } : {}), guidance }
}

function json(value: object): JsonValue {
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) throw new MuseGenerationError('invalid-response')
  return snapshot as JsonValue
}

/** Run tasks with at most `limit` in flight, keeping input order. */
async function pool<T, R>(items: readonly T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  const queue = items.entries()
  const worker = async () => { for (const [index, item] of queue) results[index] = await task(item, index) }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** Resolve a workspace file the person or agent named; files outside the Session's working directory are refused. */
async function workspaceFile(exec: ToolRunContext, path: string, expected: MuseGenerationMediaType) {
  const cwd = exec.agent?.session.header.cwd
  if (cwd === undefined) throw new MuseGenerationError('invalid-input', '需要在一个有工作目录的对话里使用本机文件。')
  const full = isAbsolute(path) ? resolve(path) : resolve(cwd, path)
  const inside = relative(cwd, full)
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) throw new MuseGenerationError('invalid-input', '只能使用当前工作目录里的文件。')
  const type = MIME[extname(full).toLowerCase()]
  if (type === undefined || type.kind !== expected) throw new MuseGenerationError('invalid-input', `${basename(full)} 不是支持的${expected === 'image' ? '图片' : '视频'}格式。`)
  const info = await stat(full).catch(() => undefined)
  if (info === undefined || !info.isFile()) throw new MuseGenerationError('invalid-input', `找不到文件 ${basename(full)}。`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(full)) hash.update(chunk as Buffer)
  return { ...type, sha256: hash.digest('hex'), body: await openAsBlob(full, { type: type.mime }) }
}

function ref(value: string): MuseGenerationRef {
  if (!token.test(value)) throw new MuseGenerationError('invalid-input', '参考编号格式不对。')
  return brandString<MuseGenerationRef>(value)
}

function refs(values: readonly string[] | undefined): MuseGenerationRef[] {
  return (values ?? []).map(ref)
}

/** A request key the gateway accepts, with room for the per-item suffix. */
function requestKey(value: string | undefined): string {
  if (value === undefined || !token.test(value) || value.length > 120) {
    throw new MuseGenerationError('invalid-input', 'request_id 必须是 1–120 个字母、数字或 . _ : - 组成的稳定编号。')
  }
  return value
}

function yuan(fen: number | null): string {
  return fen === null ? '价格未知' : `¥${(fen / 100).toFixed(2)}`
}

interface Planned<K extends MuseGenerationKind> {
  readonly body: MuseGenerationRequests[K]
  /** Workspace files to upload, with the field each reference fills. */
  readonly files: ReadonlyArray<{ readonly path: string; readonly field: 'refs' | 'first_frame' | 'source'; readonly kind: MuseGenerationMediaType }>
}

/** Register the paid generation tools and the read-only job query on the current scope.
 * @param ctx - Tool scope; `museSpend` and `approval` are read when present.
 * @param client - Current-login gateway transport.
 * @param options - Item and concurrency limits.
 */
export function mountMuseGenerationTools(ctx: Context, client: Pick<MuseGenerationClient, 'quote' | 'submit' | 'job' | 'list' | 'upload'>,
  options: MuseGenerationToolOptions): void {
  /** Ask the owner when the spending rule says so; returns whether a card was answered yes, or the refusal. */
  async function spend(exec: ToolRunContext, reason: string, fen: number | null): Promise<{ carded: boolean } | { refused: string }> {
    const gate = ctx.get('museSpend') as SpendGate | undefined
    if (gate !== undefined) {
      const answer = await gate.confirm({ exec, kind: 'spend', tool: exec.name, reason, fen: fen ?? undefined, nothing: '没有提交' })
      return answer.go ? { carded: answer.asked === true } : { refused: answer.reason }
    }
    const approval = ctx.get('approval')
    const allowed = approval !== undefined && exec.agent !== undefined && await approval.request({
      agent: exec.agent, callId: exec.callId, toolName: exec.name, reason, signal: exec.signal }) === 'allowed-once'
    return allowed ? { carded: true } : { refused: '这次生成没有得到确认，没有提交。' }
  }

  /** Upload local files, quote, confirm once for the whole call, then submit each item under its own key. */
  async function run<K extends MuseGenerationKind>(exec: ToolRunContext, operation: K, label: string, requestId: string | undefined,
    planned: readonly Planned<K>[], quoteOnly: boolean): Promise<JsonValue> {
    if (planned.length === 0 || planned.length > options.maxItems) throw new MuseGenerationError('invalid-input', `一次最多 ${options.maxItems} 条。`)
    const base = quoteOnly ? '' : requestKey(requestId)
    // Uploads cost nothing and let the gateway price by the real input, such as a source video's length.
    const bodies = await pool(planned, options.concurrency, async (item) => {
      let body = item.body
      for (const file of item.files) {
        const ref = await client.upload(await workspaceFile(exec, file.path, file.kind), exec.signal)
        body = file.field === 'refs'
          ? { ...body, refs: [...((body as { refs?: readonly MuseGenerationRef[] }).refs ?? []), ref] }
          : { ...body, [file.field]: ref }
      }
      return body
    })
    const quotes: MuseGenerationQuote[] = await pool(bodies, options.concurrency,
      async body => await client.quote(operation, body, exec.signal))
    const total = quotes.some(item => item.fen === null) ? null : quotes.reduce((sum, item) => sum + (item.fen ?? 0), 0)
    if (quoteOnly) return json({ state: 'quote', fen: total, items: quotes.map((item, index) => ({ index: index + 1, fen: item.fen, basis: item.basis })) })
    const decision = await spend(exec, `${label}，共 ${planned.length} 条，报价 ${yuan(total)}。`, total)
    if ('refused' in decision) return json({ state: 'not-confirmed', reason: decision.refused })
    exec.signal.throwIfAborted()
    const outcomes = await pool(bodies, options.concurrency, async (body, index) => {
      const key = brandString<MuseGenerationRequestId>(planned.length === 1 ? base : `${base}-${index + 1}`)
      try {
        const receipt: MuseGenerationReceipt = await client.submit(operation, key, body, decision.carded, exec.signal)
        return { index: index + 1, request_id: key, job_id: receipt.job_id, state: receipt.state }
      } catch (error) {
        exec.signal.throwIfAborted()
        const { guidance: _guidance, ...rest } = failed(error)
        return { index: index + 1, request_id: key, ...rest }
      }
    })
    const accepted = outcomes.filter(item => 'job_id' in item).length
    return json({
      state: accepted === outcomes.length ? 'submitted' : accepted === 0 ? 'failed' : 'partial',
      fen: total, carded: decision.carded, jobs: outcomes,
      guidance: 'Follow each job_id with generation_job. Results are references, not files. An item marked uncertain may have been accepted: repeat the call with the same request_id and arguments to read it.',
    })
  }

  const project = { type: 'string', description: 'Project folder name recorded with the job. Defaults to the conversation\'s working folder name.' } as const
  const requestId = { type: 'string', description: 'Stable submission key (letters, digits, . _ : -). Required unless quote is true. Reuse it with identical arguments after an uncertain result; batch items get -1, -2 … appended.' } as const
  const quote = { type: 'boolean', description: 'Return the price only; nothing is submitted or charged. Named files are still uploaded so the price can use them.' } as const
  const model = { type: 'string', description: 'Model ID; omission uses the gateway default for this operation.' } as const
  const ratio = { type: 'string', enum: [...RATIOS], description: 'Aspect ratio; a model may support only some ratios.' } as const
  const defaultProject = (exec: ToolRunContext, value: string | undefined) => {
    const cwd = exec.agent?.session.header.cwd
    const name = value ?? (cwd === undefined ? undefined : basename(cwd))
    return name === undefined || name === '' ? {} : { project: name.slice(0, 100) }
  }
  const outputSpec = { schema: { type: 'json' }, render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }] } as const

  ctx.tools.register(defineTool({
    name: 'image_generate', deferLoading: true,
    description: 'Generate images through the company gateway, charged to the signed-in person. Each item is one prompt with its own references and aspect ratio; count asks for several images from that prompt. References are result refs from earlier jobs or image files in the working folder. Returns one job per item; results are refs that generation_job reads. quote:true prices the call without spending.',
    parameters: {
      request_id: requestId, quote, model, project,
      items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        prompt: { type: 'string', required: true },
        refs: { type: 'array', items: { type: 'string' }, description: 'Result refs used as references.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Image files in the working folder used as references.' },
        ratio, count: { type: 'integer', description: 'Images from this prompt, 1–4.' },
        based_on: { type: 'string', description: 'Result ref of the earlier image this one revises.' },
      } } },
    },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: `${args.items.length} image prompt(s)`, kind: 'execute' }),
    async execute(args, exec) {
      try {
        const planned = args.items.map((item) => {
          if (item.count !== undefined && (!Number.isInteger(item.count) || item.count < 1 || item.count > 4)) throw new MuseGenerationError('invalid-input', 'count 只能是 1–4。')
          return { body: { prompt: item.prompt, ...(item.refs === undefined ? {} : { refs: refs(item.refs) }),
            ...(item.ratio === undefined ? {} : { ratio: item.ratio }), ...(item.count === undefined ? {} : { count: item.count }),
            ...(item.based_on === undefined ? {} : { based_on: ref(item.based_on) }),
            ...(args.model === undefined ? {} : { model: args.model }), ...defaultProject(exec, args.project) },
          files: (item.files ?? []).map(path => ({ path, field: 'refs' as const, kind: 'image' as const })) }
        })
        return await run(exec, 'image', `生图（${args.model ?? '默认模型'}）`, args.request_id, planned, args.quote === true)
      } catch (error) { exec.signal.throwIfAborted(); return json(failed(error)) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_generate', deferLoading: true,
    description: 'Generate video clips through the company gateway, charged to the signed-in person. Each item is one clip: a prompt, optional reference images (result refs or image files in the working folder), an optional first frame, aspect ratio, duration and resolution. Returns one job per item; clips take minutes, follow them with generation_job. quote:true prices the call without spending.',
    parameters: {
      request_id: requestId, quote, model, project,
      items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        prompt: { type: 'string', required: true },
        refs: { type: 'array', items: { type: 'string' }, description: 'Result refs used as references.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Image files in the working folder used as references.' },
        first_frame: { type: 'string', description: 'Result ref of the first frame.' },
        first_frame_file: { type: 'string', description: 'Image file in the working folder used as the first frame.' },
        ratio, duration_sec: { type: 'number', description: 'Clip length in seconds.' },
        resolution: { type: 'string', description: 'For example 480p, 720p or 1080p.' },
        audio: { type: 'boolean', description: 'Generate sound with the picture.' },
        based_on: { type: 'string', description: 'Result ref of the earlier clip this one revises.' },
      } } },
    },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: `${args.items.length} video clip(s)`, kind: 'execute' }),
    async execute(args, exec) {
      try {
        const planned = args.items.map((item) => {
          if (item.first_frame !== undefined && item.first_frame_file !== undefined) throw new MuseGenerationError('invalid-input', '首帧只能给编号或文件其中一个。')
          if (item.duration_sec !== undefined && !(item.duration_sec > 0 && item.duration_sec <= 60)) throw new MuseGenerationError('invalid-input', 'duration_sec 要在 0–60 秒之间。')
          return { body: { prompt: item.prompt, ...(item.refs === undefined ? {} : { refs: refs(item.refs) }),
            ...(item.first_frame === undefined ? {} : { first_frame: ref(item.first_frame) }),
            ...(item.ratio === undefined ? {} : { ratio: item.ratio }),
            ...(item.duration_sec === undefined ? {} : { duration_sec: item.duration_sec }),
            ...(item.resolution === undefined ? {} : { resolution: item.resolution }),
            ...(item.audio === undefined ? {} : { audio: item.audio }),
            ...(item.based_on === undefined ? {} : { based_on: ref(item.based_on) }),
            ...(args.model === undefined ? {} : { model: args.model }), ...defaultProject(exec, args.project) },
          files: [...(item.files ?? []).map(path => ({ path, field: 'refs' as const, kind: 'image' as const })),
            ...(item.first_frame_file === undefined ? [] : [{ path: item.first_frame_file, field: 'first_frame' as const, kind: 'image' as const }])] }
        })
        return await run(exec, 'video', `生视频（${args.model ?? '默认模型'}）`, args.request_id, planned, args.quote === true)
      } catch (error) { exec.signal.throwIfAborted(); return json(failed(error)) }
    },
  }))

  const source = (value: { source?: string; file?: string }) => {
    if (value.source !== undefined && value.file === undefined) return { files: [], ref: ref(value.source) }
    if (value.source === undefined && value.file !== undefined) {
      return { files: [{ path: value.file, field: 'source' as const, kind: 'video' as const }], ref: undefined }
    }
    throw new MuseGenerationError('invalid-input', '要给 source（结果编号）或 file（工作目录里的视频）其中一个。')
  }
  // Fills the type of a body whose source is a workspace file; run() replaces it with the uploaded reference before any quote.
  const placeholder = brandString<MuseGenerationRef>('pending-upload')

  ctx.tools.register(defineTool({
    name: 'video_upscale', deferLoading: true,
    description: 'Upscale one video through the company gateway, charged to the signed-in person. The source is a result ref or a video file in the working folder. The upscaled file has no sound; generation_job save with audio_from puts the original sound back. quote:true prices it without spending.',
    parameters: { request_id: requestId, quote, model, project,
      source: { type: 'string', description: 'Result ref of the video.' },
      file: { type: 'string', description: 'Video file in the working folder.' },
      resolution: { type: 'string', description: 'Target resolution, for example 1080p.' } },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: args.source ?? args.file ?? 'video', kind: 'execute' }),
    async execute(args, exec) {
      try {
        const input = source(args)
        return await run(exec, 'upscale', '画质提升', args.request_id, [{ files: input.files, body: { source: input.ref ?? placeholder,
          ...(args.resolution === undefined ? {} : { resolution: args.resolution }),
          ...(args.model === undefined ? {} : { model: args.model }),
          ...defaultProject(exec, args.project) } }], args.quote === true)
      } catch (error) { exec.signal.throwIfAborted(); return json(failed(error)) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'subtitle_erase', deferLoading: true,
    description: 'Remove burned-in subtitles from one video through the company gateway, charged to the signed-in person. The source is a result ref or a video file in the working folder. region (x, y, w, h from 0 to 1, top-left origin) limits erasing to the subtitle area; without it the supplier finds the text. quote:true prices it without spending.',
    parameters: { request_id: requestId, quote, model, project,
      source: { type: 'string', description: 'Result ref of the video.' },
      file: { type: 'string', description: 'Video file in the working folder.' },
      region: { type: 'object', additionalProperties: false, properties: {
        x: { type: 'number', required: true }, y: { type: 'number', required: true }, w: { type: 'number', required: true }, h: { type: 'number', required: true },
      } } },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: args.source ?? args.file ?? 'video', kind: 'execute' }),
    async execute(args, exec) {
      try {
        const input = source(args)
        const region = args.region
        if (region !== undefined && ![region.x, region.y, region.w, region.h].every(value => value >= 0 && value <= 1)
          || region !== undefined && (region.w === 0 || region.h === 0 || region.x + region.w > 1 || region.y + region.h > 1)) {
          throw new MuseGenerationError('invalid-input', 'region 要在画面以内，数值 0–1。')
        }
        return await run(exec, 'erase', '字幕擦除', args.request_id, [{ files: input.files, body: { source: input.ref ?? placeholder,
          ...(region === undefined ? {} : { region }), ...(args.model === undefined ? {} : { model: args.model }),
          ...defaultProject(exec, args.project) } }], args.quote === true)
      } catch (error) { exec.signal.throwIfAborted(); return json(failed(error)) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'generation_job', deferLoading: true,
    description: 'Read generation jobs. get reads one job_id: state, progress when the supplier reports it, error, result refs, stored prompt head and cost. list pages one person\'s jobs by time (yourself unless who names someone you may read), filtered by state, kind, time, project or prompt text; a page may hold fewer rows than limit while next continues. Reading never submits or spends.',
    parameters: {
      action: { type: 'string', enum: ['get', 'list'], required: true },
      job_id: { type: 'string', description: 'Required by get.' },
      state: { type: 'string', enum: [...STATES] }, kind: { type: 'string', enum: [...KINDS] },
      from: { type: 'string', description: 'ISO 8601 start time with time zone.' }, to: { type: 'string', description: 'ISO 8601 end time with time zone.' },
      cursor: { type: 'string', description: 'next from the previous page, unchanged.' },
      q: { type: 'string', description: 'Text to find in prompts, at most 50 characters.' },
      who: { type: 'string', description: 'Account ID to read; omission reads your own.' },
      project: { type: 'string' }, limit: { type: 'integer', description: 'Rows per page, 1–50, default 20.' },
    },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: args.job_id ?? 'jobs', kind: 'read' }),
    async execute(args, exec) {
      try {
        if (args.action === 'get') {
          if (args.job_id === undefined || !token.test(args.job_id)) throw new MuseGenerationError('invalid-input', 'get 需要 job_id。')
          return json({ state: 'ok', job: await client.job(brandString<MuseGenerationJobId>(args.job_id), exec.signal) })
        }
        if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50)) throw new MuseGenerationError('invalid-input', 'limit 只能是 1–50。')
        if (args.q !== undefined && args.q.length > 50) throw new MuseGenerationError('invalid-input', 'q 最多 50 个字。')
        const query: MuseGenerationListQuery = { ...(args.state === undefined ? {} : { state: args.state }),
          ...(args.kind === undefined ? {} : { kind: args.kind }),
          ...(args.from === undefined ? {} : { from: args.from }), ...(args.to === undefined ? {} : { to: args.to }),
          ...(args.cursor === undefined ? {} : { cursor: args.cursor }), ...(args.q === undefined ? {} : { q: args.q }),
          ...(args.who === undefined ? {} : { who: args.who }), ...(args.project === undefined ? {} : { project: args.project }),
          ...(args.limit === undefined ? {} : { limit: args.limit }) }
        return json({ state: 'ok', ...await client.list(query, exec.signal) })
      } catch (error) { exec.signal.throwIfAborted(); return json(failed(error)) }
    },
  }))

  // This plugin owns the paid tools, so it names them as the ones whose spending is asked under every permission mode.
  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval')
    if (approval === undefined) return
    for (const name of MUSE_GENERATION_PAID_TOOLS) {
      scope.effect(() => approval.allowMoneyAsks(name), `muse-account: ${name} asks spending under every policy`)
    }
  })
}
