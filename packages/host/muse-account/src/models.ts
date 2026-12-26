/** Session-bound Muse models registered beside user-managed providers. */
import { createHash } from 'node:crypto'
import type { Context, Events } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LlmError, ReasoningEffortId, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type {
  AdapterRegistrationHandle,
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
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
import { museSessionIdentity, readMuseSession } from './session.ts'
import { MuseGatewayError, museGatewayStatusFailure, type MuseAccountGateway, type MuseAccountIdentity } from './gateway.ts'
import { museAccountAllowed } from './account-pin.ts'
import { removeModelAccessFile } from './model-access.ts'
import { safeMuseModelStream } from './model-errors.ts'
import type { UnknownMuseModelFailure } from './model-errors.ts'
import { deepSeekFlashRelay, MuseModelRequestTrace } from './model-request-trace.ts'
import { callBotOf } from './call-labels.ts'

/** Public catalog metadata; any supplier address or credential field a gateway adds is discarded unread. */
const metadata = z.object({ providers: z.array(z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), name: z.string().min(1).max(200),
  models: z.array(z.object({
    id: z.string().min(1).max(200), name: z.string().min(1).max(200),
    contextWindow: z.number().int().positive(), maxTokens: z.number().int().positive(),
    input: z.array(z.enum(['text', 'image'])).min(1),
    reasoningEfforts: z.union([z.literal(false), z.record(z.string(), z.string().nullable())]),
    defaultReasoningEffort: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    /** One-line role the company gives the model; gateways before the role list omit it. */
    description: z.string().min(1).max(200).optional(),
    /**
     * Set while the gateway knows the route refuses this model (the company's balance there ran out, or the supplier has
     * no channel for it); the description then says so. Gateways before the availability marks omit it.
     */
    unavailable: z.object({ reason: z.string().min(1).max(40) }).optional(),
  }).superRefine((model, context) => {
    const level = model.defaultReasoningEffort
    if (level !== undefined && (model.reasoningEfforts === false
      || typeof model.reasoningEfforts[level] !== 'string' || !model.reasoningEfforts[level].length)) {
      context.addIssue({ code: 'custom', path: ['defaultReasoningEffort'], message: 'Model default effort must be offered' })
    }
  })).max(256),
})).max(100) })
/**
 * Neutral display name of every registered account route. The gateway's supplier names stay
 * server-side: clients list model ids only, and the route id remains the request address.
 */
const managedProviderName = 'Muse'

const modelName = (id: string): string => id.slice(id.lastIndexOf('/') + 1)

type AccountModel = z.infer<typeof metadata>['providers'][number]['models'][number]
type FailoverRoute = { readonly provider: string; readonly model: AccountModel }
type MuseModelRoute = { readonly provider: string; readonly model: string }

const jubianTestedRelay = 'jubian-tested'

/** The direct route the profile's built-in default selection names; the Muse mirror of it is `muse-cloud-deepseek-official`. */
const BUILT_IN_DEFAULT_PROVIDER = 'deepseek-official'
const SIGN_IN_FIRST = '请先登录 Muse。打开侧栏的「个人空间」完成登录后再发消息。Sign in to Muse under Personal space, then send again.'
/** Longest a new Agent waits for the signed-in account's model catalog to finish loading, capped by the request timeout. */
const CATALOG_WAIT_MS = 5000
const CATALOG_UNAVAILABLE = 'Muse 的模型列表还没加载出来（网络或服务暂时不可用），稍后再发。The Muse model list is not available yet; try again shortly.'

/** Only known supplier failures are safe to repeat on another account route. */
const failoverCodes = new Set(['QUOTA', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED', 'EMPTY_RESPONSE'])

function modelFamily(id: string): string {
  return modelName(id).toLowerCase().replace(/[-.].*$/su, '')
}

/** Capture account catalog defaults with the same prepared generation as its request stream. */
class MusePiAiAdapter extends PiAiAdapter {
  constructor(
    options: PiAiAdapterOptions,
    private readonly defaultEffort: (provider: string, model: string) => ReasoningEffortId | undefined,
    private readonly description: (provider: string, model: string) => string | undefined,
    private readonly authorizationSignal: () => AbortSignal,
    private readonly providerSelectable: (provider: string) => boolean,
    private readonly modelSelectable: (provider: string, model: string) => boolean,
    private readonly trace: MuseModelRequestTrace,
    private readonly reportUnknown: (route: MuseModelRoute, failure: UnknownMuseModelFailure) => void,
  ) {
    super(options)
  }

  override providerInfo(provider: string): LlmProviderInfo {
    const info = super.providerInfo(provider)
    return this.providerSelectable(provider) ? info : { ...info, selectable: false }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return (await super.listModels(provider)).map((model) => {
      const description = this.description(provider, model.id)
      const described = description === undefined ? model : { ...model, description }
      return this.modelSelectable(provider, model.id) ? described : { ...described, selectable: false }
    })
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return (await this.prepareCall(provider, model, signal)).model
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const defaultEffort = this.defaultEffort(provider, model)
    const authorization = this.authorizationSignal()
    const prepared = await super.prepareCall(provider, model, signal)
    return { ...prepared,
      model: defaultEffort === undefined || prepared.model.reasoning === undefined ? prepared.model
        : { ...prepared.model, reasoning: { ...prepared.model.reasoning, defaultEffort } },
      stream: options => this.trace.stream(options, () => safeMuseModelStream(() => {
        const signal = options.signal === undefined ? authorization : AbortSignal.any([authorization, options.signal])
        return prepared.stream({ ...options, signal })
      }, (failure) => { this.reportUnknown({ provider: options.provider, model: options.model }, failure) })),
    }
  }

}

/**
 * Wait for an operation until the signal aborts. After the abort the wait ends, the operation keeps running, and its
 * later failure reaches no caller.
 */
async function untilStopped(operation: Promise<void>, signal: AbortSignal): Promise<void> {
  let stop!: () => void
  const stopped = new Promise<void>((resolve) => { stop = resolve })
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
  try { await Promise.race([operation, stopped]) }
  finally { signal.removeEventListener('abort', stop) }
}

/** Process-local authorization for one verified Muse CLI model catalog. */
export interface MuseCliLogin {
  /** Opaque account binding scoped to the gateway origin and environment. Never a bearer credential. */
  readonly accountKey: string
  /** Exact provider and model ids available for a new request through this account. */
  readonly routes: readonly { readonly provider: string; readonly model: string }[]
  /**
   * Check a selection against this catalog. Use isCurrent before acting on a saved selection.
   * @param provider - Registered Muse route id.
   * @param model - Exact model id advertised on that route.
   * @returns False for replaced catalogs and all other routes.
   */
  readonly allowsModel: (provider: string, model: string) => boolean
  /**
   * Check the saved login and local account pin without contacting the gateway.
   * @returns False after replacement, logout, local revocation or Host disposal.
   */
  readonly isCurrent: () => Promise<boolean>
}

/** Product-selected origin and polling limits, with a testable HTTP transport. */
export interface MuseModelsOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
  /** Leave another Host's legacy model file untouched. Omission keeps desktop cleanup. */
  readonly preserveAccountHome?: boolean
  /** Read-only desktop login checks for an isolated CLI. Omission keeps desktop selection and failover. */
  readonly cli?: { readonly gateway: Pick<MuseAccountGateway, 'identity'>; readonly pinFile: string | undefined }
  readonly excludedModelPrefixes?: readonly string[]
  readonly excludedModels?: readonly { providerId: string; modelId: string }[]
  /** Provider/model pairs registered as text-only whatever the gateway catalog states. */
  readonly textOnlyModels?: readonly { providerId: string; modelId: string }[]
  readonly excludedProviderIds?: readonly string[]
  readonly hiddenProviderIds?: readonly string[]
  readonly visibleModels?: readonly { providerId: string; modelId: string }[]
  /** Base64 image-byte budget resolved by the provider adapter; omission keeps its default. */
  readonly modelRequestImageMaxBytes?: number
  /** Maximum time to wait for the first and each subsequent stream chunk. */
  readonly modelStreamIdleTimeoutMs?: number
  /** Provider retry policy given to every account route; omission keeps the adapter default. */
  readonly modelRetryPolicy?: RetryPolicyConfig
}

/** Own Muse registrations and repair defaults whose matching direct route has no credential. */
export class MuseModels {
  private profiles = new Map<string, ResolvedPiAiProviderProfile>()
  private readonly revisions = new WeakMap<ResolvedPiAiProviderProfile, string>()
  private authorization = new AbortController()
  private defaultEfforts: ReadonlyMap<string, ReasoningEffortId> = new Map()
  private descriptions: ReadonlyMap<string, string> = new Map()
  /** `<route>:<model>` of the models the gateway marks unavailable: callable for saved Sessions, never offered anew. */
  private unavailable: ReadonlySet<string> = new Set()
  private registration: AdapterRegistrationHandle | undefined
  private revision: string | undefined
  private cliLogin: MuseCliLogin | undefined
  /** Saved login the gateway answered 401 for; its catalog is not requested again until another login replaces it. */
  private rejectedRevision: string | undefined
  private signature: string | undefined
  private queue = Promise.resolve()
  private readonly stop = new AbortController()
  private readonly adapter: PiAiAdapter
  private readonly trace: MuseModelRequestTrace
  private readonly selectionRepairs = new Set<Promise<void>>()
  private readonly disposeAgentCreated: () => void
  private readonly disposeRequestError: () => void
  private readonly disposeStreamGuard: () => void
  private readonly attemptedProviders = new WeakMap<Agent, {
    session: Agent['session']
    turn: number
    providers: Set<string>
    sourceModel: AccountModel
  }>()
  private failoverRoutes: readonly FailoverRoute[] = []

  constructor(private readonly ctx: Context, private readonly options: MuseModelsOptions) {
    const trace = this.trace = new MuseModelRequestTrace(options.baseUrl, (record) => { ctx.logger.info(JSON.stringify(record)) },
      sessionId => callBotOf(ctx, sessionId))
    const adapterOptions: PiAiAdapterOptions = {
      prepareHeaders: (request, headers) => trace.headers(request,
        ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers)),
      profiles: () => this.profiles,
      resolveApiKey: async (_provider, profile) => {
        const session = await readMuseSession(options.sessionFile, options.baseUrl)
        if (this.stop.signal.aborted || !session || session.revision !== this.revisions.get(profile)) {
          throw new LlmError('Please sign in to Muse and refresh the model list', 'MISSING_CREDENTIAL')
        }
        const token = session.cookie.slice(session.cookie.indexOf('=') + 1)
        trace.credential(session.cookie)
        trace.credential(token)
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
      (provider, model) => this.descriptions.get(`${provider}:${model}`), () => this.authorization.signal, provider => this.providerSelectable(provider),
      (provider, model) => this.modelSelectable(provider, model), trace,
      ({ provider, model }, failure) => {
        ctx.logger.warn(
          `Muse model failure reported as UNKNOWN: provider=${JSON.stringify(provider)} model=${JSON.stringify(model)}`
          + ` source=${failure.source} errorClass=${JSON.stringify(failure.errorClass ?? null)}`
          + ` code=${JSON.stringify(failure.code ?? null)} message=${JSON.stringify(failure.message ?? null)}`,
        )
      })
    this.disposeAgentCreated = ctx.on('agent/created', async ({ agent, signal }) => {
      if (this.options.cli) return
      await this.catalogSettled(signal ?? this.stop.signal)
      await this.repairSelection(agent, signal ?? this.stop.signal)
      return undefined
    })
    this.disposeStreamGuard = ctx.on('llm/stream', (options, next) => this.guardBuiltInDefault(options, next))
    this.disposeRequestError = ctx.on('agent/request-error', (payload, next) => this.failover(payload, next))
  }

  /** Delegate the route's own retry policy before considering another account supplier. */
  private async failover(
    { agent, turn, provider, failure, signal }: Parameters<Events['agent/request-error']>[0],
    next: () => Promise<RequestErrorAction>,
  ): Promise<RequestErrorAction> {
    const recovery = await next()
    if (this.options.cli) return recovery?.kind === 'retry' ? recovery : undefined
    if (recovery !== undefined) return recovery
    if (!provider.startsWith('muse-cloud-') || !failoverCodes.has(failure.code) || this.isStopped() || signal.aborted) return
    if ([deepSeekFlashRelay, 'jubian-pro', jubianTestedRelay].some(route => provider === `muse-cloud-${route}`)) return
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

  /**
   * Withdraw models immediately and await pending catalog and selection work.
   * A refresh stops waiting for its initial-default settings write here; that write finishes without the refresh.
   * @returns Completion after every previously queued refresh has settled.
   */
  async dispose(): Promise<void> {
    this.stop.abort()
    this.cliLogin = undefined
    this.authorization.abort()
    this.trace.dispose()
    this.disposeAgentCreated()
    this.disposeRequestError()
    this.disposeStreamGuard()
    this.registration?.()
    this.registration = undefined
    this.profiles = new Map()
    this.defaultEfforts = new Map()
    this.descriptions = new Map()
    this.unavailable = new Set()
    this.failoverRoutes = []
    await Promise.allSettled([this.queue, ...this.selectionRepairs])
  }

  /**
   * Serialize refreshes, publishing only metadata for the still-current login.
   * @returns Completion after registration and default selection, retaining any concurrently saved choice.
   */
  refresh(): Promise<void> {
    if (this.options.cli) return this.verifyCliLogin().then(() => undefined)
    const operation = this.queue.then(() => this.synchronize())
    this.queue = operation.catch(() => { /* The requesting caller receives the failure. */ })
    return operation
  }

  /**
   * Serialize identity verification with catalog registration. A failed check retires the previous catalog.
   * @returns A Host-only account binding and its allowed routes, or a fixed gateway error.
   */
  verifyCliLogin(): Promise<MuseCliLogin> {
    const cli = this.options.cli
    if (!cli) return Promise.reject(new MuseGatewayError('gateway-unavailable'))
    const operation = this.queue.then(async () => {
      if (this.isStopped()) throw new MuseGatewayError('gateway-unavailable')
      this.clear()
      try {
        const session = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
        if (!session || this.isStopped() || session.revision === this.rejectedRevision) {
          throw new MuseGatewayError('invalid-credentials')
        }
        const identity = await cli.gateway.identity(session.cookie)
        if (!identity.accountId || identity.username !== session.username
          || (session.environment !== undefined && session.environment !== identity.environment)
          || !await museAccountAllowed(cli.pinFile, identity)) throw new MuseGatewayError('account-not-allowed')
        const stamp = museSessionIdentity(session)
        await this.synchronize(stamp)
        if (this.revision !== session.revision || this.isStopped()) throw new MuseGatewayError('invalid-credentials')
        const login = this.bindCliLogin(identity, stamp, cli.pinFile)
        if (!await login.isCurrent()) throw new MuseGatewayError('invalid-credentials')
        this.cliLogin = login
        return login
      } catch (error) {
        if (!this.isStopped()) this.clear()
        throw error instanceof MuseGatewayError ? error : new MuseGatewayError('gateway-rejected')
      }
    })
    this.queue = operation.then(() => undefined, () => undefined)
    return operation
  }

  /** Capture the verified account and login fingerprint only. The saved cookie stays out of the handle. */
  private bindCliLogin(identity: MuseAccountIdentity, stamp: string, pinFile: string | undefined): MuseCliLogin {
    const catalog = this.profiles
    const active = () => !this.isStopped() && catalog === this.profiles
    const accountKey = createHash('sha256')
      .update(JSON.stringify(['muse-cli', this.options.baseUrl, identity.environment ?? null, identity.accountId]))
      .digest('hex')
    const routes = Object.freeze(this.failoverRoutes
      .filter(({ provider, model }) => this.providerSelectable(provider) && this.modelSelectable(provider, model.id))
      .map(({ provider, model }) => Object.freeze({ provider, model: model.id })))
    if (!routes.length) throw new MuseGatewayError('gateway-rejected')
    return Object.freeze({
      accountKey, routes,
      allowsModel: (provider: string, model: string) => active() && routes.some(
        route => route.provider === provider && route.model === model,
      ),
      isCurrent: async () => {
        if (!active()) return false
        const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl).catch(() => null)
        if (current && museSessionIdentity(current) === stamp && current.username === identity.username
          && (current.environment === undefined || current.environment === identity.environment)
          && await museAccountAllowed(pinFile, identity)) return active()
        if (active()) this.clear()
        return false
      },
    })
  }

  private clear(): void {
    this.cliLogin = undefined
    this.authorization.abort()
    this.authorization = new AbortController()
    this.registration?.replace([])
    this.profiles = new Map()
    this.defaultEfforts = new Map()
    this.descriptions = new Map()
    this.unavailable = new Set()
    this.failoverRoutes = []
    this.revision = undefined
    this.signature = undefined
  }

  private isStopped(): boolean {
    return this.stop.signal.aborted
  }

  private async synchronize(expectedLogin?: string): Promise<void> {
    if (this.isStopped()) return
    if (!this.options.preserveAccountHome) await removeModelAccessFile(this.options.sessionFile)
    if (this.isStopped()) return
    const session = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (this.isStopped()) return
    if (expectedLogin !== undefined && (!session || museSessionIdentity(session) !== expectedLogin)) {
      throw new MuseGatewayError('invalid-credentials')
    }
    if (!session) { this.clear(); return }
    if (session.revision === this.rejectedRevision) { this.clear(); throw new MuseGatewayError('gateway-rejected') }
    if (this.revision !== session.revision) this.clear()
    if (this.isStopped()) return
    if ((await readMuseSession(this.options.sessionFile, this.options.baseUrl))?.revision !== session.revision) return
    if (this.isStopped()) return
    const response = await (this.options.fetcher ?? fetch)(new URL('/api/desktop-models/providers', this.options.baseUrl), {
      headers: { cookie: session.cookie }, redirect: 'error',
      signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(this.options.requestTimeoutMs)]),
    }).catch(() => { throw new MuseGatewayError('gateway-unavailable') })
    if (response.status === 401) {
      const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
      if (current?.revision !== session.revision) return
      this.clear()
      this.rejectedRevision = session.revision
      throw new MuseGatewayError('gateway-rejected')
    }
    if (this.options.cli && !response.ok) {
      if (response.status === 429) throw new MuseGatewayError('rate-limited')
      throw museGatewayStatusFailure(response.status)
    }
    if (!response.ok) throw new MuseGatewayError('gateway-unavailable')
    const text = await response.text()
    if (text.length > 2 * 1024 * 1024) throw new MuseGatewayError('gateway-rejected')
    let data: z.infer<typeof metadata>
    try { data = metadata.parse(JSON.parse(text)) } catch { throw new MuseGatewayError('gateway-rejected') }
    const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    this.stop.signal.throwIfAborted()
    if (current?.revision !== session.revision) { this.clear(); return }
    const signature = JSON.stringify(data)
    if (signature === this.signature && session.revision === this.revision) {
      if (!this.options.cli) await this.repairLiveSelections()
      return
    }
    const providers: Record<string, PiAiProviderProfile> = {}
    const defaults = new Map<string, ReasoningEffortId>()
    const descriptions = new Map<string, string>()
    const unavailable = new Set<string>()
    const failoverRoutes: FailoverRoute[] = []
    for (const provider of data.providers) {
      if (this.options.excludedProviderIds?.includes(provider.id)) continue
      const id = `muse-cloud-${provider.id}`
      if (Object.hasOwn(providers, id)) throw new MuseGatewayError('gateway-rejected')
      const allowedModels = provider.models.filter(model => !(this.options.excludedModelPrefixes ?? [])
        .some(prefix => modelName(model.id).toLowerCase().startsWith(prefix.toLowerCase()))
        && !(this.options.excludedModels ?? []).some(excluded => excluded.providerId === provider.id && excluded.modelId === model.id))
        // A model the deployment knows to read text only is registered and offered to failover as text-only.
        .map(model => (this.options.textOnlyModels ?? []).some(entry => entry.providerId === provider.id && entry.modelId === model.id)
          ? { ...model, input: ['text' as const] } : model)
      if (!allowedModels.length) continue
      for (const model of allowedModels) {
        if (model.defaultReasoningEffort !== undefined) defaults.set(`${id}:${model.id}`, ReasoningEffortId(model.defaultReasoningEffort))
        if (model.description !== undefined) descriptions.set(`${id}:${model.id}`, model.description)
        if (model.unavailable !== undefined) unavailable.add(`${id}:${model.id}`)
        failoverRoutes.push({ provider: id, model })
      }
      providers[id] = {
        displayName: managedProviderName, api: 'openai-completions',
        baseURL: `${this.options.baseUrl}/api/desktop-models/${provider.id}`,
        headers: { origin: this.options.baseUrl },
        ...(this.options.modelRequestImageMaxBytes === undefined ? {}
          : { maxRequestImageBytes: this.options.modelRequestImageMaxBytes }),
        ...(this.options.modelStreamIdleTimeoutMs === undefined ? {} : { streamIdleTimeoutMs: this.options.modelStreamIdleTimeoutMs }),
        ...(this.options.modelRetryPolicy === undefined ? {} : { retryPolicy: this.options.modelRetryPolicy }),
        // The role line is shown beside the model, never sent to the route.
        models: allowedModels.map(({ description: _role, unavailable: _mark, ...model }) => {
          const arkDeepSeek = provider.id === 'volcengine-ark'
            && /^deepseek-v4(?:-1|\.1)-flash-(?:260910|261017)$/.test(modelName(model.id))
          const bailianDeepSeek = provider.id === 'alibaba-bailian' && model.id === 'deepseek-v4.1-flash-1017'
          return { ...model,
            ...(provider.id === 'yunying' && model.id === 'gemini-3.1-pro' ? { googleThoughtSummaries: true } : {}),
            compat: { supportsReasoningEffort: model.reasoningEfforts !== false,
              // A later system message keeps the cached prompt prefix. 剧变 accepts it for its DeepSeek Flash ids (checked
              // 2026-11-28); they keep the plain request format, and reasoning arrives without a thinking parameter.
              ...((provider.id === 'deepseek-official' && ['deepseek-flash', 'deepseek-v4.1-flash-261017'].includes(model.id))
                || (provider.id === 'jubian' && ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-abliterated'].includes(model.id))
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
          ...(['deepseek-official', deepSeekFlashRelay, 'jubian-pro'].includes(provider.id)
            ? { thinkingFormat: 'deepseek' as const, requiresReasoningContentOnAssistantMessages: true } : {}) },
      }
    }
    const candidate = resolveProfiles(providers)
    for (const profile of candidate.values()) this.revisions.set(profile, session.revision)
    const previous = this.profiles
    const previousDefaults = this.defaultEfforts
    const previousDescriptions = this.descriptions
    const previousUnavailable = this.unavailable
    const previousRoutes = this.failoverRoutes
    this.profiles = candidate
    this.defaultEfforts = defaults
    this.descriptions = descriptions
    this.unavailable = unavailable
    this.failoverRoutes = failoverRoutes
    try {
      if (this.registration) this.registration.replace([...candidate.keys()])
      else if (candidate.size) this.registration = this.ctx.llm.registerAdapter([...candidate.keys()], this.adapter)
    } catch (error) {
      this.profiles = previous; this.defaultEfforts = previousDefaults; this.descriptions = previousDescriptions
      this.unavailable = previousUnavailable
      this.failoverRoutes = previousRoutes
      throw error
    }
    this.revision = session.revision
    if (!this.options.cli) await this.selectInitialDefault(providers, session.revision)
    this.signature = signature
    if (!this.options.cli) await this.repairLiveSelections()
  }

  /**
   * Whether a direct route has no key of the person's own: nothing configured, or only a key the process environment
   * supplies. The Muse routes replace such a route; a key saved in Settings is the person's own and is kept.
   */
  private async directRouteWithoutOwnKey(provider: string): Promise<boolean> {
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
    if (typeof ref !== 'string' || ref.length === 0) return false
    const info = await credentials.describe(credentialRef(ref))
    return !info.configured || info.source === 'env'
  }

  /**
   * A first message sent while the signed-in account's catalog is still loading waits for it (at most
   * {@link CATALOG_WAIT_MS}), so the Agent's default route is repaired from the catalog instead of staying on a
   * direct route.
   */
  private async catalogSettled(signal: AbortSignal): Promise<void> {
    if (this.isStopped() || this.profiles.size > 0) return
    if (await readMuseSession(this.options.sessionFile, this.options.baseUrl) === null) return
    const limit = AbortSignal.timeout(Math.min(this.options.requestTimeoutMs, CATALOG_WAIT_MS))
    const ended = new Promise<void>((resolve) => {
      for (const stop of [limit, signal, this.stop.signal]) stop.addEventListener('abort', () => { resolve() }, { once: true })
    })
    await Promise.race([this.queue, ended])
  }

  /**
   * Refuse a request on the built-in default direct route when the person has no key of their own for it and no Muse
   * mirror of it is registered: the environment's `DEEPSEEK_API_KEY` is not this product's credential. The refusal tells
   * the person to sign in (or that the catalog is not loaded yet) in place of an upstream key error.
   */
  private async *guardBuiltInDefault(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    if (this.options.cli && (!this.cliLogin?.allowsModel(options.provider, options.model) || !await this.cliLogin.isCurrent())) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: CATALOG_UNAVAILABLE } } }
      return
    }
    if (options.provider === BUILT_IN_DEFAULT_PROVIDER && !this.isStopped()
      && !this.profiles.has(`muse-cloud-${BUILT_IN_DEFAULT_PROVIDER}`) && await this.directRouteWithoutOwnKey(BUILT_IN_DEFAULT_PROVIDER)) {
      const signedIn = await readMuseSession(this.options.sessionFile, this.options.baseUrl) !== null
      const message = signedIn ? CATALOG_UNAVAILABLE : SIGN_IN_FIRST
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message } } }
      return
    }
    yield* next()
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
    if (!await this.directRouteWithoutOwnKey(expected.provider)) return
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
    if (!await this.directRouteWithoutOwnKey(expected.provider)) return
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
    // A model the gateway marks unavailable is neither offered for a new choice nor tried as another route.
    if (this.unavailable.has(`${provider}:${model}`)) return false
    return !this.providerHidden(provider) || (this.options.visibleModels ?? [])
      .some(item => provider === `muse-cloud-${item.providerId}` && item.modelId === model)
  }

  private async selectInitialDefault(providers: Record<string, PiAiProviderProfile>, revision: string): Promise<void> {
    const settings = this.ctx.get('settings')
    const section = settings?.describe().find(row => String(row.ns) === 'agent-default-model')
    if (!settings || !section) return
    const user = section.user as { provider?: string; model?: string }
    const selectable: Record<string, PiAiProviderProfile> = {}
    for (const [provider, profile] of Object.entries(providers)) {
      const models = profile.models?.filter(model => this.modelSelectable(provider, model.id))
      if (this.providerSelectable(provider) && models?.length) selectable[provider] = { ...profile, models }
    }
    const matchingCloud = user.provider ? `muse-cloud-${user.provider}` : undefined
    if (user.provider && !user.provider.startsWith('muse-cloud-')
      && (!matchingCloud || !selectable[matchingCloud] || !await this.directRouteWithoutOwnKey(user.provider))) return
    // A saved default stays even when its route is hidden from new selections; hiding withdraws the choice, not the model.
    if (user.provider && providers[user.provider]?.models?.some(model => model.id === user.model)) return
    const first = matchingCloud && selectable[matchingCloud]
      ? [matchingCloud, selectable[matchingCloud]] as const
      : Object.entries(selectable).find(([provider]) => !this.providerHidden(provider)) ?? Object.entries(selectable)[0]
    const model = first?.[1].models?.find(model => model.id === user.model) ?? first?.[1].models?.[0]
    const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (this.stop.signal.aborted || current?.revision !== revision) return
    if (first && model) {
      // The write reconciles profile entries through the Loader. A Loader that is unloading this plugin waits for this
      // refresh in dispose(), so waiting for the write past dispose() would never end.
      const write = settings.replace('agent-default-model', { provider: first[0], model: model.id }, section.revision)
      try { await untilStopped(write, this.stop.signal) }
      catch (error) { if (!(error instanceof SettingsConflictError)) throw error }
    }
  }
}
