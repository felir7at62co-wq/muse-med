/** Session-bound Muse models registered beside user-managed providers. */
import type { Context, Events } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LlmError, ReasoningEffortId, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type {
  AdapterRegistrationHandle,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  GenerateOptions,
  RetryPolicyConfig,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { Agent, ModelSelection, RequestErrorAction } from '@deepseek-ai/dsh-agent'
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { PiAiAdapter, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiAdapterOptions, PiAiProviderProfile, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { SettingsConflictError } from '@deepseek-ai/dsh-settings'
import { z } from 'zod'
import { readMuseSession } from './session.ts'
import { MuseGatewayError } from './gateway.ts'
import { clearModelAccess, saveModelAccess } from './model-access.ts'
import { safeMuseModelStream } from './model-errors.ts'
import { streamWithModelLease } from './model-direct.ts'
import { MuseModelRequestTrace } from './model-request-trace.ts'
import { MuseModelUsageReporter, type MuseModelUsageObserver } from './model-usage.ts'

const supplierAccess = z.object({
  baseURL: z.string().max(2048).refine((value) => {
    try {
      const url = new URL(value)
      return !url.username && !url.password && !url.search && !url.hash
        && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    } catch { return false }
  }),
  apiKey: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/),
})

const metadata = z.object({ providers: z.array(z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), name: z.string().min(1).max(200),
  access: supplierAccess.optional(),
  transport: z.enum(['relay', 'leased']).optional(),
  models: z.array(z.object({
    id: z.string().min(1).max(200), name: z.string().min(1).max(200),
    contextWindow: z.number().int().positive(), maxTokens: z.number().int().positive(),
    input: z.array(z.enum(['text', 'image'])).min(1),
    reasoningEfforts: z.union([z.literal(false), z.record(z.string(), z.string().nullable())]),
    defaultReasoningEffort: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  }).superRefine((model, context) => {
    const level = model.defaultReasoningEffort
    if (level !== undefined && (model.reasoningEfforts === false
      || typeof model.reasoningEfforts[level] !== 'string' || !model.reasoningEfforts[level].length)) {
      context.addIssue({ code: 'custom', path: ['defaultReasoningEffort'], message: 'Model default effort must be offered' })
    }
  })).max(256),
})).max(100), transport: z.enum(['relay', 'direct']).optional() }).superRefine((data, context) => {
  if (data.providers.some(provider => provider.transport === 'leased' && provider.id !== 'zhipu-official')
    || data.providers.some(provider => provider.transport !== undefined ? provider.access !== undefined
      : data.transport === 'direct' ? !provider.access : provider.access !== undefined)) {
    context.addIssue({ code: 'custom', message: 'Supplier access must match the negotiated transport' })
  }
})
const modelName = (id: string): string => id.slice(id.lastIndexOf('/') + 1)

type AccountModel = z.infer<typeof metadata>['providers'][number]['models'][number]
type FailoverRoute = { readonly provider: string; readonly model: AccountModel }

/** Only known supplier failures are safe to repeat on another account route. */
const failoverCodes = new Set(['UPSTREAM_CREDENTIAL_REJECTED', 'QUOTA', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED', 'EMPTY_RESPONSE'])

function modelFamily(id: string): string {
  return modelName(id).toLowerCase().replace(/[-.].*$/su, '')
}

type DirectStream = (options: GenerateOptions, signal: AbortSignal) => AsyncIterable<StreamChunk>

/** Capture account catalog defaults with the same prepared generation as its request stream. */
class MusePiAiAdapter extends PiAiAdapter {
  constructor(
    options: PiAiAdapterOptions,
    private readonly defaultEffort: (provider: string, model: string) => ReasoningEffortId | undefined,
    private readonly authorizationSignal: () => AbortSignal,
    private readonly providerSelectable: (provider: string) => boolean,
    private readonly modelSelectable: (provider: string, model: string) => boolean,
    private readonly streamOverride: (provider: string, model: string) => DirectStream | undefined,
    private readonly trace: MuseModelRequestTrace,
    private readonly usageObserver: (provider: string) => Promise<MuseModelUsageObserver | undefined>,
  ) {
    super(options)
  }

  override providerInfo(provider: string): LlmProviderInfo {
    const info = super.providerInfo(provider)
    return this.providerSelectable(provider) ? info : { ...info, selectable: false }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return (await super.listModels(provider)).map(model => this.modelSelectable(provider, model.id)
      ? model : { ...model, selectable: false })
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return (await this.prepareCall(provider, model, signal)).model
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const defaultEffort = this.defaultEffort(provider, model)
    const authorization = this.authorizationSignal()
    const direct = this.streamOverride(provider, model)
    const preparedCall = super.prepareCall(provider, model, signal)
    const [prepared, settled] = await Promise.all([preparedCall, this.usageObserver(provider)])
    return { ...prepared,
      model: defaultEffort === undefined || prepared.model.reasoning === undefined ? prepared.model
        : { ...prepared.model, reasoning: { ...prepared.model.reasoning, defaultEffort } },
      stream: options => this.trace.stream(options, () => safeMuseModelStream(() => {
        const signal = options.signal === undefined ? authorization : AbortSignal.any([authorization, options.signal])
        return direct ? direct(options, signal) : prepared.stream({ ...options, signal })
      }, () => this.trace.authFailure()), settled),
    }
  }

}

/** Product-selected origin and polling limits, with a testable HTTP transport. */
export interface MuseModelsOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
  readonly excludedModelPrefixes?: readonly string[]
  readonly excludedModels?: readonly { providerId: string; modelId: string }[]
  readonly excludedProviderIds?: readonly string[]
  readonly hiddenProviderIds?: readonly string[]
  readonly visibleModels?: readonly { providerId: string; modelId: string }[]
  readonly defaultModelRollout?: { readonly revision: string; readonly providerId: string; readonly modelId: string }
  /** Base64 image-byte budget resolved by the provider adapter; omission keeps its default. */
  readonly modelRequestImageMaxBytes?: number
  readonly modelStreamIdleTimeoutMs?: number
  /** Provider retry policy given to every account route; omission keeps the adapter default. */
  readonly modelRetryPolicy?: RetryPolicyConfig
}

/** Own Muse registrations and repair defaults whose matching direct route has no credential. */
export class MuseModels {
  private profiles = new Map<string, ResolvedPiAiProviderProfile>()
  private readonly revisions = new WeakMap<ResolvedPiAiProviderProfile, string>()
  private readonly keys = new WeakMap<ResolvedPiAiProviderProfile, string>()
  private readonly leased = new WeakMap<ResolvedPiAiProviderProfile, PiAiProviderProfile>()
  private authorization = new AbortController()
  private defaultEfforts: ReadonlyMap<string, ReasoningEffortId> = new Map()
  private registration: AdapterRegistrationHandle | undefined
  private revision: string | undefined
  private signature: string | undefined
  private queue = Promise.resolve()
  private readonly stop = new AbortController()
  private readonly adapter: PiAiAdapter
  private readonly trace: MuseModelRequestTrace
  private readonly usage: MuseModelUsageReporter
  private readonly selectionRepairs = new Set<Promise<void>>()
  private readonly disposeAgentCreated: () => void
  private readonly disposeRequestError: () => void
  private readonly attemptedProviders = new WeakMap<Agent, {
    session: Agent['session']
    turn: number
    providers: Set<string>
    sourceModel: AccountModel
  }>()
  private failoverRoutes: readonly FailoverRoute[] = []

  constructor(private readonly ctx: Context, private readonly options: MuseModelsOptions) {
    this.usage = new MuseModelUsageReporter(options, () => {
      ctx.logger.warn('Muse direct model token usage could not be saved; account totals may be incomplete.')
    })
    const trace = this.trace = new MuseModelRequestTrace(options.baseUrl, (record) => { ctx.logger.info(JSON.stringify(record)) })
    const adapterOptions: PiAiAdapterOptions = {
      prepareHeaders: (request, headers) => trace.headers(request,
        ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers)),
      onProviderResponse: (request, response) => { trace.observeResponse(request, response) },
      onStreamWait: trace.observeWait,
      profiles: () => this.profiles,
      resolveApiKey: async (_provider, profile) => {
        const session = await readMuseSession(options.sessionFile, options.baseUrl)
        if (this.stop.signal.aborted || !session || session.revision !== this.revisions.get(profile)) {
          throw new LlmError('Please sign in to Muse and refresh the model list', 'MISSING_CREDENTIAL')
        }
        const token = session.cookie.slice(session.cookie.indexOf('=') + 1)
        trace.credential(session.cookie)
        trace.credential(token)
        const key = this.keys.get(profile)
        if (key !== undefined) return trace.credential(key)
        if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new LlmError('Muse session is invalid', 'MISSING_CREDENTIAL')
        return trace.credential(token)
      },
      auth: {
        credentials: {
          read: () => Promise.resolve(undefined), list: () => Promise.resolve([]),
          modify: () => Promise.reject(new Error('Muse credentials are managed by account login')),
          delete: () => Promise.resolve(),
        },
        authContext: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
      },
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, () => undefined, ref),
      onProviderFailure: ({ provider, model, code, status, requestId }) => {
        if (this.stop.signal.aborted) return
        ctx.logger.warn(
          `Muse model request failed: provider=${JSON.stringify(provider)}`
          + ` model=${JSON.stringify(model)} code=${JSON.stringify(code)}`
          + ` status=${status ?? 'unavailable'} requestId=${JSON.stringify(trace.identifier(requestId, 'id'))}`,
        )
      },
    }
    this.adapter = new MusePiAiAdapter(adapterOptions, (provider, model) => this.defaultEfforts.get(`${provider}:${model}`),
      () => this.authorization.signal, provider => this.providerSelectable(provider),
      (provider, model) => this.modelSelectable(provider, model),
      (provider, model) => this.directStream(adapterOptions, provider, model), trace,
      (provider) => {
        const profile = this.profiles.get(provider)
        const revision = profile && this.revisions.get(profile)
        return profile && revision && (this.keys.has(profile) || this.leased.has(profile))
          ? this.usage.prepare(revision) : Promise.resolve(undefined)
      })
    this.disposeAgentCreated = ctx.on('agent/created', async ({ agent, signal }) => {
      await this.repairSelection(agent, signal ?? this.stop.signal)
      return undefined
    })
    this.disposeRequestError = ctx.on('agent/request-error', (payload, next) => this.failover(payload, next))
  }

  /** Delegate the route's own retry policy before considering another account supplier. */
  private async failover(
    { agent, turn, provider, failure, signal }: Parameters<Events['agent/request-error']>[0],
    next: () => Promise<RequestErrorAction>,
  ): Promise<RequestErrorAction> {
    const recovery = await next()
    if (recovery !== undefined) return recovery
    if (!provider.startsWith('muse-cloud-') || !failoverCodes.has(failure.code) || this.isStopped() || signal.aborted) return
    const owner = scopeOf(this.ctx)
    if (owner !== undefined && !scopeChainOf(agent).includes(owner)) return
    const header = agent.session.requestHeader()
    const selected = agent.model.current()
    const explicitEffort = header?.adapterDefaults?.reasoningEffort === true ? undefined : header?.config.reasoningEffort
    if (header?.config.provider !== provider || selected?.provider !== provider || selected.model !== header.config.model
      || selected.reasoningEffort !== explicitEffort) return
    const source = this.failoverRoutes.find(route => route.provider === provider && route.model.id === selected.model)
    const revision = this.revision
    const profiles = this.profiles
    if (!source || !revision || !profiles.has(provider)) return
    const currentSession = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    signal.throwIfAborted()
    if (this.isStopped() || this.revision !== revision || this.profiles !== profiles
      || currentSession?.revision !== revision) return
    const attempts = this.attemptedProviders.get(agent)
    const sameTurn = attempts?.session === agent.session && attempts.turn === turn
    const tried = sameTurn ? attempts.providers : new Set<string>()
    const sourceModel = sameTurn ? attempts.sourceModel : source.model
    if (!sameTurn) this.attemptedProviders.set(agent, { session: agent.session, turn, providers: tried, sourceModel })
    tried.add(provider)
    const needsImage = agent.session.deriveMessages().some(message => message.content.some(block =>
      block.type === 'image' && block.offloaded !== true))
    const explicitMaxTokens = header.adapterDefaults?.maxTokens === true ? undefined : header.config.maxTokens
    const routes = this.failoverRoutes.filter(route => route.provider !== provider && !tried.has(route.provider)
      && profiles.has(route.provider) && this.providerSelectable(route.provider)
      && this.modelSelectable(route.provider, route.model.id)
      && route.model.contextWindow >= sourceModel.contextWindow
      && (explicitMaxTokens === undefined || route.model.maxTokens >= explicitMaxTokens)
      && route.model.input.includes('text')
      && (!needsImage || route.model.input.includes('image'))
      && (selected.reasoningEffort === undefined || route.model.reasoningEfforts !== false
        && Object.hasOwn(route.model.reasoningEfforts, selected.reasoningEffort)))
    routes.sort((a, b) => {
      const rank = (route: FailoverRoute): number => route.model.id === sourceModel.id ? 0
        : modelFamily(route.model.id) === modelFamily(sourceModel.id) ? 1 : 2
      return rank(a) - rank(b)
    })
    const target = routes[0]
    if (target === undefined) {
      if (tried.size > 1) throw LlmError.fromFailure({ message: 'All compatible Muse model providers are unavailable. Please retry later.', code: 'MUSE_PROVIDERS_EXHAUSTED' })
      return
    }
    signal.throwIfAborted()
    return { kind: 'switch', selection: { provider: target.provider, model: target.model.id,
      ...(selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort }) } }
  }

  private directStream(adapterOptions: PiAiAdapterOptions, provider: string, model: string): DirectStream | undefined {
    const profile = this.profiles.get(provider)
    const spec = profile && this.leased.get(profile)
    const revision = profile && this.revisions.get(profile)
    if (!spec || !revision) return undefined
    return (options, signal) => streamWithModelLease({ ...this.options, revision }, model, signal,
      (access, requestSignal) => {
        const profiles = resolveProfiles({ [provider]: { ...spec, baseURL: access.baseURL, headers: {} } })
        const adapter = new PiAiAdapter({ ...adapterOptions, profiles: () => profiles,
          resolveApiKey: () => Promise.resolve(this.trace.credential(access.apiKey)) })
        return adapter.stream({ ...options, signal: requestSignal })
      })
  }

  /**
   * Withdraw models immediately and await pending catalog, selection, and private-file work.
   * @returns Completion after every previously queued refresh has settled.
   */
  async dispose(): Promise<void> {
    this.stop.abort()
    this.authorization.abort()
    this.trace.dispose()
    this.disposeAgentCreated()
    this.disposeRequestError()
    this.registration?.()
    this.registration = undefined
    this.profiles = new Map()
    this.defaultEfforts = new Map()
    this.failoverRoutes = []
    await Promise.allSettled([this.queue, ...this.selectionRepairs, this.usage.dispose()])
  }

  /**
   * Serialize refreshes, publishing only metadata for the still-current login.
   * @returns Completion after registration and default selection, retaining any concurrently saved choice.
   */
  refresh(): Promise<void> {
    const operation = this.queue.then(() => this.synchronize())
    this.queue = operation.catch(() => { /* The requesting caller receives the failure. */ })
    return operation
  }

  private async clear(revision = this.revision): Promise<void> {
    this.authorization.abort()
    this.authorization = new AbortController()
    this.registration?.replace([])
    this.profiles = new Map()
    this.defaultEfforts = new Map()
    this.failoverRoutes = []
    this.revision = undefined
    this.signature = undefined
    await clearModelAccess(this.options.sessionFile, this.options.baseUrl, revision, this.stop.signal)
  }

  private isStopped(): boolean {
    return this.stop.signal.aborted
  }

  private async synchronize(): Promise<void> {
    if (this.isStopped()) return
    const session = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (this.isStopped()) return
    if (!session) { await this.clear(); return }
    if (this.revision !== session.revision) await this.clear()
    if (this.isStopped()) return
    if ((await readMuseSession(this.options.sessionFile, this.options.baseUrl))?.revision !== session.revision) return
    if (this.isStopped()) return
    const response = await (this.options.fetcher ?? fetch)(new URL('/api/desktop-models/providers', this.options.baseUrl), {
      headers: { cookie: session.cookie, 'x-muse-model-access': 'direct-v1', 'x-muse-provider-routing': 'mixed-v1', 'x-muse-zhipu-direct': 'leased-v1' }, redirect: 'error',
      signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(this.options.requestTimeoutMs)]),
    }).catch(() => { throw new MuseGatewayError('gateway-unavailable') })
    if (response.status === 401) {
      const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
      if (current?.revision !== session.revision) return
      await this.clear(session.revision)
      throw new MuseGatewayError('gateway-rejected')
    }
    if (!response.ok) throw new MuseGatewayError('gateway-unavailable')
    let text = await response.text()
    if (text.length > 2 * 1024 * 1024) throw new MuseGatewayError('gateway-rejected')
    let announcement: unknown
    try { announcement = JSON.parse(text) } catch { throw new MuseGatewayError('gateway-rejected') }
    if (typeof announcement === 'object' && announcement !== null && Reflect.get(announcement, 'transport') === 'direct') {
      const access = await (this.options.fetcher ?? fetch)(new URL('/api/desktop-models/access', this.options.baseUrl), {
        headers: { cookie: session.cookie, 'x-muse-model-access': 'direct-v1', 'x-muse-provider-routing': 'mixed-v1', 'x-muse-zhipu-direct': 'leased-v1' }, redirect: 'error',
        signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(this.options.requestTimeoutMs)]),
      }).catch(() => { throw new MuseGatewayError('gateway-unavailable') })
      if (access.status === 401) {
        const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
        if (current?.revision !== session.revision) return
        await this.clear(session.revision)
        throw new MuseGatewayError('gateway-rejected')
      }
      if (!access.ok) throw new MuseGatewayError('gateway-unavailable')
      text = await access.text()
    }
    if (text.length > 2 * 1024 * 1024) throw new MuseGatewayError('gateway-rejected')
    let data: z.infer<typeof metadata>
    try { data = metadata.parse(JSON.parse(text)) } catch { throw new MuseGatewayError('gateway-rejected') }
    if (typeof announcement === 'object' && announcement !== null && Reflect.get(announcement, 'transport') === 'direct'
      && data.transport !== 'direct') throw new MuseGatewayError('gateway-rejected')
    const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    this.stop.signal.throwIfAborted()
    if (current?.revision !== session.revision) { await this.clear(); return }
    const signature = JSON.stringify(data)
    if (signature === this.signature && session.revision === this.revision) {
      await this.repairLiveSelections()
      return
    }
    const providers: Record<string, PiAiProviderProfile> = {}
    const defaults = new Map<string, ReasoningEffortId>()
    const failoverRoutes: FailoverRoute[] = []
    for (const provider of data.providers) {
      if (this.options.excludedProviderIds?.includes(provider.id)) continue
      const id = `muse-cloud-${provider.id}`
      if (Object.hasOwn(providers, id)) throw new MuseGatewayError('gateway-rejected')
      const allowedModels = provider.models.filter(model => !(this.options.excludedModelPrefixes ?? [])
        .some(prefix => modelName(model.id).toLowerCase().startsWith(prefix.toLowerCase()))
        && !(this.options.excludedModels ?? []).some(excluded => excluded.providerId === provider.id && excluded.modelId === model.id))
      if (!allowedModels.length) continue
      for (const model of allowedModels) {
        if (model.defaultReasoningEffort !== undefined) defaults.set(`${id}:${model.id}`, ReasoningEffortId(model.defaultReasoningEffort))
        failoverRoutes.push({ provider: id, model })
      }
      providers[id] = {
        displayName: `Muse · ${provider.name}`, api: 'openai-completions',
        baseURL: provider.access?.baseURL ?? `${this.options.baseUrl}/api/desktop-models/${provider.id}`,
        ...(provider.access === undefined ? { headers: { origin: this.options.baseUrl } } : {}),
        ...(this.options.modelRequestImageMaxBytes === undefined ? {}
          : { maxRequestImageBytes: this.options.modelRequestImageMaxBytes }),
        ...(this.options.modelStreamIdleTimeoutMs === undefined ? {} : { streamIdleTimeoutMs: this.options.modelStreamIdleTimeoutMs }),
        ...(this.options.modelRetryPolicy === undefined ? {} : { retryPolicy: this.options.modelRetryPolicy }),
        models: allowedModels.map((model) => {
          const arkDeepSeek = provider.id === 'volcengine-ark'
            && /^deepseek-v4(?:-1|\.1)-flash-(?:260910|261017)$/.test(modelName(model.id))
          const bailianDeepSeek = provider.id === 'alibaba-bailian' && model.id === 'deepseek-v4.1-flash-1017'
          return { ...model,
            ...(provider.id === 'yunying' && model.id === 'gemini-3.1-pro' ? { googleThoughtSummaries: true } : {}),
            compat: { supportsReasoningEffort: model.reasoningEfforts !== false,
              ...(provider.id === 'deepseek-official'
                && ['deepseek-flash', 'deepseek-v4.1-flash-261017'].includes(model.id)
                ? { supportsMidConvoSystemMessages: true } : {}),
              ...(provider.id === 'yunying' && model.id === 'gpt-6.1-sol' ? { maxTokensField: 'max_completion_tokens' as const } : {}),
              ...(arkDeepSeek || bailianDeepSeek ? {
                thinkingFormat: bailianDeepSeek ? 'qwen' as const : 'deepseek' as const,
                requiresReasoningContentOnAssistantMessages: true,
              } : {}),
              ...(/^glm-5\.3(?:-|$)/i.test(modelName(model.id)) ? {
                thinkingFormat: provider.id === 'zhipu-official' ? 'zai' as const : 'deepseek' as const,
                ...(provider.id === 'zhipu-official' ? { zaiToolStream: true } : {}),
                requiresReasoningContentOnAssistantMessages: true,
              } : {}) } }
        }),
        compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens',
          ...(provider.id === 'deepseek-official' ? { thinkingFormat: 'deepseek' as const, requiresReasoningContentOnAssistantMessages: true } : {}) },
      }
    }
    const candidate = resolveProfiles(providers)
    for (const [id, profile] of candidate) {
      this.revisions.set(profile, session.revision)
      const key = data.providers.find(provider => `muse-cloud-${provider.id}` === id)?.access?.apiKey
      if (key !== undefined) this.keys.set(profile, key)
      if (data.providers.some(provider => `muse-cloud-${provider.id}` === id && provider.transport === 'leased')) {
        this.leased.set(profile, { ...providers[id] })
      }
    }
    if (data.transport === 'direct') {
      const access = data.providers.flatMap(provider => provider.access && candidate.has(`muse-cloud-${provider.id}`)
        ? [{ id: provider.id, access: provider.access }] : [])
      const accepted = await saveModelAccess(this.options.sessionFile, this.options.baseUrl, session.revision, access, this.stop.signal)
      if (this.isStopped()) return
      if (!accepted) { await this.clear(); return }
    } else await clearModelAccess(this.options.sessionFile, this.options.baseUrl, session.revision, this.stop.signal)
    const publishedSession = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (this.isStopped()) return
    if (publishedSession?.revision !== session.revision) { await this.clear(); return }
    const previous = this.profiles
    const previousDefaults = this.defaultEfforts
    const previousRoutes = this.failoverRoutes
    this.profiles = candidate
    this.defaultEfforts = defaults
    this.failoverRoutes = failoverRoutes
    try {
      if (this.registration) this.registration.replace([...candidate.keys()])
      else if (candidate.size) this.registration = this.ctx.llm.registerAdapter([...candidate.keys()], this.adapter)
    } catch (error) { this.profiles = previous; this.defaultEfforts = previousDefaults; this.failoverRoutes = previousRoutes; throw error }
    this.revision = session.revision
    await this.selectInitialDefault(providers, session.revision)
    this.signature = signature
    await this.repairLiveSelections()
  }

  private async directRouteMissingCredential(provider: string): Promise<boolean> {
    const credentials = this.ctx.get('credentials')
    const settings = this.ctx.get('settings')
    const route = this.ctx.llm.listConfigurableProviders().find(row => row.provider === provider)
    if (!credentials || !settings || !route) return false
    let profile = settings.describe({ redactSecrets: true }).find(row => row.ns === route.settingsNs)?.value
    for (const key of route.settingsPath) {
      profile = typeof profile === 'object' && profile !== null ? Reflect.get(profile, key) : undefined
    }
    if (typeof profile !== 'object' || profile === null) return false
    const ref: unknown = Reflect.get(profile, 'apiKeyEnv')
    return typeof ref === 'string' && ref.length > 0 && !(await credentials.describe(credentialRef(ref))).configured
  }

  private async repairLiveSelections(): Promise<void> {
    await Promise.all((this.ctx.get('agents')?.list() ?? []).map(agent => this.repairSelection(agent, this.stop.signal)))
  }

  private repairSelection(agent: Agent, signal: AbortSignal): Promise<void> {
    if (this.isStopped()) return Promise.resolve()
    const owner = scopeOf(this.ctx)
    if (owner !== undefined && !scopeChainOf(agent).includes(owner)) return Promise.resolve()
    const expected = agent.model.current()
    if (expected === undefined) return Promise.resolve()
    const operation = this.repairSelectedRoute(agent, expected, signal)
    this.selectionRepairs.add(operation)
    void operation.finally(() => { this.selectionRepairs.delete(operation) }).catch(() => {
      // The catalog refresh or serial Agent creation receives the original failure.
    })
    return operation
  }

  /** Commit a future-step route only while the complete observed choice and account generation remain current. */
  private async repairSelectedRoute(agent: Agent, expected: Readonly<ModelSelection>, signal: AbortSignal): Promise<void> {
    const provider = `muse-cloud-${expected.provider}`
    const profile = this.profiles.get(provider)
    const revision = this.revision
    if (!profile || !this.catalogCurrent(provider, profile) || signal.aborted) return
    if (!await this.directRouteMissingCredential(expected.provider)) return
    if (!this.catalogCurrent(provider, profile)) return
    let advertised: boolean
    try {
      advertised = (await this.ctx.llm.listModels(provider)).some(model => model.id === expected.model)
    } catch (error) {
      if (!this.catalogCurrent(provider, profile)) return
      signal.throwIfAborted()
      throw error
    }
    if (!advertised || !this.catalogCurrent(provider, profile)) return
    signal.throwIfAborted()
    const resolved = await this.ctx.llm.resolveCallConfig({ ...expected, provider }).catch((error: unknown) => {
      if (error instanceof LlmError && error.code === 'UNSUPPORTED_REASONING_EFFORT') return undefined
      if (!this.catalogCurrent(provider, profile) || signal.aborted) return undefined
      throw error
    })
    if (resolved === undefined) return
    if (!await this.directRouteMissingCredential(expected.provider)) return
    const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (this.isStopped()) return
    signal.throwIfAborted()
    if (!this.catalogCurrent(provider, profile) || current?.revision !== revision
      || this.ctx.get('agents')?.get(agent.id) !== agent) return
    const selected = agent.model.current()
    if (selected?.provider !== expected.provider || selected.model !== expected.model
      || selected.reasoningEffort !== expected.reasoningEffort) return
    agent.model.select({ provider: resolved.provider, model: resolved.model,
      ...(expected.reasoningEffort === undefined || resolved.reasoningEffort === undefined
        ? {} : { reasoningEffort: ReasoningEffortId(resolved.reasoningEffort) }) })
  }

  private catalogCurrent(provider: string, profile: ResolvedPiAiProviderProfile): boolean {
    return !this.stop.signal.aborted && this.profiles.get(provider) === profile
  }

  private providerSelectable(provider: string): boolean {
    return !this.providerHidden(provider) || (this.options.visibleModels ?? [])
      .some(model => provider === `muse-cloud-${model.providerId}`)
  }

  private providerHidden(provider: string): boolean {
    return (this.options.hiddenProviderIds ?? []).some(id => provider === `muse-cloud-${id}`)
  }

  private modelSelectable(provider: string, model: string): boolean {
    return !this.providerHidden(provider) || (this.options.visibleModels ?? [])
      .some(item => provider === `muse-cloud-${item.providerId}` && item.modelId === model)
  }

  private async isCurrentSession(revision: string): Promise<boolean> {
    const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    return !this.isStopped() && current?.revision === revision
  }

  private async selectInitialDefault(providers: Record<string, PiAiProviderProfile>, revision: string): Promise<void> {
    const settings = this.ctx.get('settings')
    const section = settings?.describe().find(row => String(row.ns) === 'agent-default-model')
    if (!settings || !section) return
    const user = section.user as { provider?: string; model?: string; appliedDefaultRevision?: string }
    const selectable: Record<string, PiAiProviderProfile> = {}
    for (const [provider, profile] of Object.entries(providers)) {
      const models = profile.models?.filter(model => this.modelSelectable(provider, model.id))
      if (this.providerSelectable(provider) && models?.length) selectable[provider] = { ...profile, models }
    }
    const rollout = this.options.defaultModelRollout
    const target = rollout && { provider: `muse-cloud-${rollout.providerId}`, model: rollout.modelId, appliedDefaultRevision: rollout.revision }
    const applyRollout = target && user.appliedDefaultRevision !== target.appliedDefaultRevision
      && selectable[target.provider]?.models?.some(model => model.id === target.model)
    let next: { provider: string; model: string; appliedDefaultRevision?: string }
    if (applyRollout) {
      next = target
    } else {
      const matchingCloud = user.provider ? `muse-cloud-${user.provider}` : undefined
      if (user.provider && !user.provider.startsWith('muse-cloud-')
        && (!matchingCloud || !selectable[matchingCloud] || !await this.directRouteMissingCredential(user.provider))) return
      if (user.provider && selectable[user.provider]?.models?.some(model => model.id === user.model)) return
      const first = matchingCloud && selectable[matchingCloud]
        ? [matchingCloud, selectable[matchingCloud]] as const
        : Object.entries(selectable).find(([provider]) => !this.providerHidden(provider)) ?? Object.entries(selectable)[0]
      const model = first?.[1].models?.find(model => model.id === user.model) ?? first?.[1].models?.[0]
      if (!first || !model) return
      next = { provider: first[0], model: model.id,
        ...(user.appliedDefaultRevision === undefined ? {} : { appliedDefaultRevision: user.appliedDefaultRevision }) }
    }
    if (!await this.isCurrentSession(revision)) return
    try { await settings.replace('agent-default-model', next, section.revision) }
    catch (error) {
      if (!(error instanceof SettingsConflictError)) throw error
      if (applyRollout && await this.isCurrentSession(revision)) {
        // A concurrent explicit choice wins. Retain it when this profile restarts.
        await settings.update('agent-default-model', { appliedDefaultRevision: target.appliedDefaultRevision })
      }
    }
  }
}
