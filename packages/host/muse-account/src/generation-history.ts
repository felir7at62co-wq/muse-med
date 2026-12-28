/**
 * Owner-only access to historical Muse orders. This module never mounts a producer, watcher or billing fallback.
 * Workspace manifests are independent of the account and can be read entirely offline.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { principalOf } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ASSET_GENERATE_TOOL, ASSET_MANIFEST_TOOL, assetProject, assetState, readAssetManifest } from './asset-card.ts'
import { museAccountAllowed } from './account-pin.ts'
import type { MuseAccountGateway } from './gateway.ts'
import type { MuseGenerationRecordsClient } from './generation-records.ts'
import { MuseGenerationClient, MuseGenerationError } from './generation.ts'
import { generationProject, generationResult, saveHistoryJob, shownJob, type HistorySaveOptions } from './generation-tools.ts'
import type { MuseGenerationJobId, MuseGenerationOptions, MuseVideoBatchId, MuseVideoBatchView } from './generation-types.ts'
import { museSessionIdentity, readMuseSession } from './session.ts'
import { parseVideoBatchId, readHistoricalBatch } from './video-batch.ts'
import { savedVideoSettings } from './video-tools.ts'
import { VIDEO_PROJECT_KINDS, videoProjectReader, videoProjectRoute, type MuseVideoProjectReader } from './video-project-tools.ts'

interface HistoryOptions {
  readonly account: MuseGenerationOptions
  readonly pin?: { readonly file: string; readonly gateway: Pick<MuseAccountGateway, 'identity'> }
  readonly folder: string
  readonly capFallbackPercent: number
  readonly save: HistorySaveOptions
  readonly assets: boolean
}

interface ReadScope {
  readonly client: Pick<MuseGenerationClient, 'job' | 'list' | 'models' | 'media' | 'videoProject'>
  readonly signal: AbortSignal
  readonly fingerprint: string
  readonly current: () => Promise<void>
}

type Read = <T>(signal: AbortSignal | undefined, operation: (scope: ReadScope) => Promise<T>) => Promise<T>

const source = { type: 'string', required: true, enum: ['muse-history'],
  description: 'Only for a known historical Muse order. Never assume an official MCP, direct Jubian or subscription id is a Muse id.' } as const
const privateField = /^(?:cookie|authorization|token|access_token|api_key|tos_key|secret|headers|signed_url|url|download_url)$/iu
const output = { schema: { type: 'json' }, render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }] } as const
const historyOnly = 'Read Muse history only. No new request, approval, resubmission or fallback. If the selected channel lacks a capability, stop.'
const jobKinds = { image_generate: 'image', video_generate: 'video', video_upscale: 'upscale', subtitle_erase: 'erase' } as const

/** A historical reference can be used to request a file. A temporary link or private header cannot enter a model result. */
function historyResult(value: object): JsonValue {
  const scrubbed: unknown = JSON.parse(JSON.stringify(value, (key, item: unknown) => {
    if (privateField.test(key)) return undefined
    return typeof item === 'string' ? item.replace(/https?:\/\/[^\s"<>]+/giu, '[link omitted]') : item
  }))
  if (typeof scrubbed !== 'object' || !scrubbed) throw new MuseGenerationError('invalid-response')
  return generationResult(scrubbed)
}

/** Capture the login revision, revoke in-flight work on sign-out and settle all consumers before disposal. */
function loginReader(ctx: Context, options: HistoryOptions): Read {
  const { account, pin } = options
  let owner = new AbortController()
  const reads = new Set<Promise<unknown>>()
  ctx.on('muse-account/session-changed', () => {
    const previous = owner
    owner = new AbortController()
    previous.abort()
  })
  ctx.effect(() => async () => {
    owner.abort()
    await Promise.allSettled([...reads])
  }, 'muse-account: finish historical reads')
  const login = async () => {
    const session = await readMuseSession(account.sessionFile, account.baseUrl)
    if (session === null) throw new MuseGenerationError('sign-in-required')
    return session
  }
  return async (signal, operation) => {
    const lifetime = owner.signal
    const combined = signal === undefined ? lifetime : AbortSignal.any([signal, lifetime])
    const run = async () => {
      combined.throwIfAborted()
      const session = await login()
      combined.throwIfAborted()
      const fingerprint = museSessionIdentity(session)
      // A pinned Host has to prove the stable account id. The saved username cannot substitute for that grant.
      const identity = pin === undefined ? undefined : await pin.gateway.identity(session.cookie)
      const current = async () => {
        if (lifetime.aborted || fingerprint !== museSessionIdentity(await login())
          || (pin && (!identity || !await museAccountAllowed(pin.file, identity)))) throw new MuseGenerationError('forbidden')
        combined.throwIfAborted()
      }
      await current()
      const value = await operation({ client: new MuseGenerationClient(account, { fingerprint, current }), signal: combined,
        fingerprint, current })
      await current()
      return value
    }
    const pending = run()
    reads.add(pending)
    try { return await pending }
    catch (error) {
      if (lifetime.aborted) throw new MuseGenerationError('forbidden')
      throw error
    } finally { reads.delete(pending) }
  }
}

/** A missing grant or a rejected read must not produce model suggestions for a replacement channel. */
async function result(exec: ToolRunContext, operation: () => Promise<object>): Promise<JsonValue> {
  // Top-level tool arguments are extensible by default. A legacy write must not look like a successful read.
  const properties = exec.agent?.ctx.tools.executable(exec.name, exec.agent, exec.toolSet)?.parameters['properties']
  if (typeof properties !== 'object' || properties === null || typeof exec.arguments !== 'object' || exec.arguments === null
    || Object.keys(exec.arguments).some(key => !Object.hasOwn(properties, key))) {
    throw new ToolArgsError(['Only the documented historical read parameters are supported.'])
  }
  try {
    exec.signal.throwIfAborted()
    if (exec.agent === undefined || principalOf(exec.agent.ctx.invocation) !== undefined) throw new MuseGenerationError('forbidden')
    const answer = await operation()
    exec.signal.throwIfAborted()
    return historyResult(answer)
  } catch (error) {
    exec.signal.throwIfAborted()
    return { state: 'failed', code: error instanceof MuseGenerationError ? error.code : 'unavailable', guidance: historyOnly }
  }
}

/** Local-only recovery never calls the original manifest handler, including when it sees a still-running item. */
function mountAssetHistory(ctx: Context): void {
  for (const name of [ASSET_MANIFEST_TOOL, ASSET_GENERATE_TOOL]) {
    const receipts = name === ASSET_GENERATE_TOOL
    ctx.effect(() => ctx.tools.register(defineTool({
      name, deferLoading: true,
      description: receipts
        ? 'Local asset history. Inspect previous image requests by asset ids or request_id, selected versions and redo links. No generation or polling.'
        : 'Local asset manifest history. Read saved characters, scenes, props, prompts, script progress and selected files offline. No changes or sync.',
      parameters: {
        project: { type: 'string', description: 'Project folder inside this Session workspace.' },
        ...(receipts ? {
          action: { type: 'string' as const, enum: ['history'], required: true },
          ids: { type: 'array' as const, items: { type: 'string' as const } },
          request_id: { type: 'string' as const, description: 'Existing local request or batch only.' },
        } : {}),
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'Local asset history', kind: 'read' }),
      async execute(args, exec) {
        return await result(exec, async () => {
          const cwd = exec.agent?.session.header.cwd
          if (!cwd || (receipts && args.action !== 'history')) throw new MuseGenerationError('invalid-input')
          const card = await readAssetManifest(await assetProject(cwd, args.project))
          if (!card) throw new MuseGenerationError('not-found')
          const ids = args.ids, key = args.request_id
          if ((ids && !ids.length) || key === '') throw new MuseGenerationError('invalid-input')
          const items = card.items.flatMap((item) => {
            if (ids && !ids.includes(item.id)) return []
            const versions = item.versions.filter(v => key === undefined || v.batch === key || v.request_id === key)
            if (key !== undefined && !versions.length) return []
            return [{ id: item.id, category: item.category, name: item.name, prompt: item.prompt, files: item.files,
              model: item.model, base: item.base, picked: item.picked, state: assetState(item),
              version_list: versions.map(v => ({ n: v.n, state: v.state, at: v.at, file: v.file, model: v.model,
                quote_fen: v.quote_fen, cost_fen: v.cost_fen, reason: v.reason, job_id: v.job_id,
                request_id: v.request_id, batch: v.batch, redo_of: v.redo_of, waits_for: v.waits_for,
                jubian_asset_id: v.jubian?.asset_id, jubian_state: v.jubian?.state, portrait: v.portrait?.char_id,
                portrait_status: v.portrait?.status })) }]
          })
          if ((ids || key !== undefined) && !items.length) throw new MuseGenerationError('not-found')
          return { state: 'ok', source: 'workspace', read_only: true, title: card.title, read: card.read, items }
        })
      },
    })), 'muse-account: local history ' + name)
  }
}

/** An exact, typed receipt check also prevents a gateway returning a different job from being used for a save. */
async function receipt(scope: ReadScope, id: string | undefined) {
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(id)) throw new MuseGenerationError('invalid-input')
  const job = await scope.client.job(brandString<MuseGenerationJobId>(id), scope.signal)
  if (job.job_id !== id) throw new MuseGenerationError('invalid-response')
  return shownJob(job)
}

/** Use the existing defaults check and the saved batch projection without constructing a runner. */
function batch(options: HistoryOptions, scope: ReadScope, id: MuseVideoBatchId, episode?: string, session?: string) {
  return readHistoricalBatch(options.folder, id, episode, options.capFallbackPercent, session, job => receipt(scope, job))
}

// Keep the runtime guard for direct invocations as well as schema-validated tools.
function checkAction(actual: string, ...allowed: string[]): void {
  if (!allowed.includes(actual)) throw new MuseGenerationError('invalid-input')
}

/** Desktop-only tools. Every account request requires an explicit historical source, independent of the production provider. */
function mountOrderHistory(ctx: Context, read: Read, options: HistoryOptions): void {
  const run = (exec: ToolRunContext, origin: string, operation: (scope: ReadScope) => Promise<object>) =>
    result(exec, async () => {
      if (origin !== 'muse-history') throw new MuseGenerationError('invalid-input')
      return { source: origin, ...await read(exec.signal, operation) }
    })
  for (const [original, kind] of Object.entries(jobKinds)) {
    // Subscription providers may already own image_generate and video_generate. Neither owner may impersonate the other.
    const name = ctx.tools.schemas().some(tool => tool.name === original) ? 'muse_' + kind + '_history' : original
    ctx.effect(() => ctx.tools.register(defineTool({
      name, deferLoading: true, description: historyOnly + ' Inspect one original ' + kind + ' receipt. Use generation_job save for the original file.',
      parameters: { source, action: { type: 'string', enum: ['get'], required: true }, job_id: { type: 'string', required: true } },
      output,
      async execute(args, exec) {
        return await run(exec, args.source, async (scope) => {
          checkAction(args.action, 'get')
          const job = await receipt(scope, args.job_id)
          if (job.kind !== kind) throw new MuseGenerationError('invalid-response')
          return { state: 'ok', job }
        })
      },
    })), 'muse-account: history ' + kind)
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'generation_job', deferLoading: true,
    description: historyOnly + ' List original jobs with cursor, get one job_id with costs and failures, or save its original files under the working folder.',
    parameters: {
      source, action: { type: 'string', enum: ['list', 'get', 'save'], required: true },
      job_id: { type: 'string' }, dir: { type: 'string' }, kind: { type: 'string', enum: ['image', 'video', 'upscale', 'erase'] },
      project: { type: 'string' }, cursor: { type: 'string' }, limit: { type: 'integer' },
      state: { type: 'string', enum: ['queued', 'running', 'done', 'failed', 'canceled', 'uncertain'] },
      q: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
    },
    output,
    presentCall: args => ({ card: 'generic', title: 'Muse history', kind: args.action === 'save' ? 'edit' : 'read' }),
    async execute(args, exec) {
      return await run(exec, args.source, async (scope) => {
        if (args.action === 'list') {
          if (args.job_id !== undefined || args.dir !== undefined || (args.limit !== undefined && (args.limit < 1 || args.limit > 50))
            || (args.q !== undefined && args.q.length > 50)) throw new MuseGenerationError('invalid-input')
          const page = await scope.client.list({ ...generationProject(args.project),
            ...(args.kind === undefined ? {} : { kind: args.kind }), ...(args.state === undefined ? {} : { state: args.state }),
            ...(args.cursor === undefined ? {} : { cursor: args.cursor }), ...(args.limit === undefined ? {} : { limit: args.limit }),
            ...(args.q === undefined ? {} : { q: args.q }), ...(args.from === undefined ? {} : { from: args.from }),
            ...(args.to === undefined ? {} : { to: args.to }) }, scope.signal)
          return { state: 'ok', ...page, items: page.items.map(shownJob) }
        }
        checkAction(args.action, 'get', 'save')
        const job = await receipt(scope, args.job_id)
        if (args.kind !== undefined && job.kind !== args.kind) throw new MuseGenerationError('invalid-response')
        if (args.action === 'get') return { state: 'ok', job }
        return await saveHistoryJob(ctx, { ...exec, signal: scope.signal }, scope.client, options.save, job, args.dir, scope.current)
      })
    },
  })), 'muse-account: historical orders')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'video_settings', deferLoading: true, description: historyOnly + ' Inspect legacy video models and saved Session defaults without changing them.',
    parameters: { source, action: { type: 'string', enum: ['get'], required: true } }, output,
    async execute(args, exec) {
      return await run(exec, args.source, async (scope) => {
        checkAction(args.action, 'get')
        const listing = (await scope.client.models(scope.signal)).video
        return { state: 'ok', settings: await savedVideoSettings(ctx, exec), ...listing }
      })
    },
  })), 'muse-account: legacy video settings')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'video_batch', deferLoading: true, description: historyOnly + ' Inspect the last recorded state of an original batch. No resume, live monitoring or stop.',
    parameters: { source, action: { type: 'string', enum: ['get'], required: true }, batch_id: { type: 'string', required: true },
      episode: { type: 'string' } }, output,
    async execute(args, exec) {
      return await run(exec, args.source, async (scope) => {
        checkAction(args.action, 'get')
        if (!exec.agent) throw new MuseGenerationError('forbidden')
        return { state: 'ok', snapshot: true, batch: await batch(options, scope, parseVideoBatchId(args.batch_id), args.episode, exec.agent.session.id) }
      })
    },
  })), 'muse-account: historical video batches')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'video_project', deferLoading: true,
    description: historyOnly + ' Inspect original projects, episodes, shots, candidate clips and selections. Use list shot with episode_id and cursor to page.',
    parameters: { source, action: { type: 'string', enum: ['get', 'list'], required: true },
      kind: { type: 'string', enum: [...VIDEO_PROJECT_KINDS], required: true },
      id: { type: 'string' }, project_id: { type: 'string' }, episode_id: { type: 'string' }, shot_id: { type: 'string' },
      cursor: { type: 'string' }, limit: { type: 'integer' } }, output,
    async execute(args, exec) {
      return await run(exec, args.source, async (scope) => {
        checkAction(args.action, 'get', 'list')
        const route = videoProjectRoute(args)
        if (route.method !== 'GET') throw new MuseGenerationError('forbidden')
        const answer = await scope.client.videoProject('GET', route.path, undefined, scope.signal)
        if (answer.status < 200 || answer.status >= 300) return { state: 'refused', status: answer.status }
        return { state: 'ok', value: answer.body }
      })
    },
  })), 'muse-account: historical projects')
}

/**
 * Supply existing owner reads on both Hosts and local tools only on Desktop. Never expose an estimate, stop or resume.
 * @param ctx - Account scope.
 * @param mode - Shared owner service or local Desktop workspace.
 * @param options - Private locations and bounded transfer settings.
 * @returns The account service readers, each pinned to one login for the full operation.
 */
export async function mountGenerationHistory(ctx: Context, mode: 'account' | 'workspace', options: HistoryOptions): Promise<{
  generation: Pick<MuseGenerationClient, 'job' | 'media'>
  guardRecords: (records: MuseGenerationRecordsClient) => Pick<MuseGenerationRecordsClient, 'records'>
  videoBatchHistory: (id: MuseVideoBatchId, episode?: string) => Promise<MuseVideoBatchView>
}> {
  const read = loginReader(ctx, options)
  if (mode === 'workspace') {
    await ctx.inject(['tools'], (scope) => {
      if (options.assets) mountAssetHistory(scope)
      mountOrderHistory(scope, read, options)
      const projects: MuseVideoProjectReader = {
        project: (id, signal) => read(signal, s => videoProjectReader(s.client).project(id, s.signal)),
        episode: (id, signal) => read(signal, s => videoProjectReader(s.client, true).episode(id, s.signal)),
        clips: (id, signal) => read(signal, s => videoProjectReader(s.client).clips(id, s.signal)),
        media: (id, signal) => read(signal, s => videoProjectReader(s.client).media(id, s.signal)),
        choose: () => Promise.reject(new MuseGenerationError('forbidden')),
      }
      scope.effect(() => scope.provide('museVideoProjects', projects), 'muse-account: historical project reader')
    }).await()
  }
  const generation: Pick<MuseGenerationClient, 'job' | 'media'> = {
    job: (id, signal) => read(signal, s => receipt(s, id)),
    media: (refs, signal, size) => read(signal, s => s.client.media(refs, s.signal, size)),
  }
  const guardRecords = (records: MuseGenerationRecordsClient): Pick<MuseGenerationRecordsClient, 'records'> => ({
    records: request => read(undefined, s => records.records(request, s.fingerprint, s.signal)),
  })
  const videoBatchHistory = (id: MuseVideoBatchId, episode?: string) => read(undefined, s => batch(options, s, id, episode))
  return { generation, guardRecords, videoBatchHistory }
}
