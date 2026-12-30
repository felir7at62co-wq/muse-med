/** Authenticated Remote methods for MUSE account setup in Desktop Settings. */

import type { Context } from '@deepseek-ai/cordis'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { MuseAccountController, MuseAccountInputError } from './account.ts'
import { MuseGatewayError } from './gateway.ts'
import type { MuseBrowserLogin } from './browser-login.ts'
import type { MuseAccountComputers, MuseBrowserLoginAttempt, MuseBrowserLoginId, MuseBrowserLoginResult } from './types.ts'
import { MuseAsrClient, type MuseAsrJob, type MuseAsrPurpose, type MuseAsrServiceListing, type MuseAsrServiceVersion } from './asr.ts'
import type { MuseCliLogin, MuseModels } from './models.ts'
import { MuseFeedbackError, type MuseFeedbackClient } from './feedback.ts'
import type { MuseFeedbackRequest, MuseFeedbackReceipt } from './types.ts'
import type { MuseDesktopRemote } from './desktop-remote.ts'
import { MuseVoiceSlotError, type MuseVoiceSlotRequest, type MuseVoiceSlotsClient } from './voice-slots.ts'
import { museDataFailure, type MuseDataStationClient } from './data-station.ts'
import { readRank, type MuseRankStation } from './data-rank.ts'
import { MUSE_CONNECTORS, type MuseConnectorId } from '@deepseek-ai/dsh-muse-connector-token-mask'
import { MuseConnectorError, type MuseConnectorClient } from './connectors.ts'
import { MuseAdminError, museAdminFailure, type MuseAdminConsoleClient } from './admin-console.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { museGenerationRecordsFailure, type MuseGenerationRecordsClient } from './generation-records.ts'
import { generationRatio, MuseGenerationError, type MuseGenerationClient } from './generation.ts'
import type {
  MuseGenerationJobId, MuseGenerationRef, MuseVideoBatchId, MuseVideoSettings, MuseVideoSettingsChoice,
} from './generation-types.ts'
import { parseVideoBatchId, type MuseVideoBatches } from './video-batch.ts'
import { videoSettingsToSave, type MuseBotSettings } from './video-tools.ts'
import type {
  MuseGenerationJobView, MuseGenerationMediaItem, MuseGenerationMediaSize, MuseGenerationRecords, MuseGenerationRecordsRequest,
  MuseVideoBatchActivities, MuseVideoBatchReading, MuseVideoEstimateEdits, MuseVideoModelView,
} from './types.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MuseAdminPeople, MuseAdminRecords, MuseAdminRecordsRequest, MuseAdminSystems, MuseAdminUsage, MuseAdminUsageRequest } from './types.ts'
import { museAdministratorFailure, type MuseAdministratorsClient } from './administrators.ts'
import { MuseCreditError, type MuseCreditClient, type MuseCreditTransferRequest, type MuseCreditWho } from './credit.ts'
import type { MuseCreditMe, MuseCreditSpent, MuseCreditSpentRequest, MuseCreditSummary, MuseCreditTransferResult, MuseCreditTransfers, MuseCreditWallets } from './types.ts'
import type { MuseAdministratorChange, MuseAdministratorChangeRequest, MuseAdministratorConfirmRequest, MuseAdministratorConfirmation, MuseAdministrators } from './types.ts'
import type { MuseDataBoards, MuseDataCollector, MuseDataPeriod, MuseDataPeriodRequest, MuseDataPlatform, MuseDataRush, MuseDataStock, MuseDataStockRequest, MuseDataWorkDetail, MuseDataWorks, MuseDataWorksRequest } from './types.ts'
import type { MuseRankFilter, MuseRankOptions, MuseRankView } from './types.ts'
import type { MuseJubianConsoleSync } from './jubian-console-sync.ts'
import type { MuseJubianConsoleSave } from './types.ts'
import type { MuseConnectorStates, MuseAccountDetails, MuseAccountDetailsRequest, MuseAccountLoginRequest, MuseAccountLoginResult, MuseAccountRelayUsage, MuseAccountStatus, MuseAccountStatusRequest } from './types.ts'

/** Account operations implemented by the product-home controller. */
type AccountOperations = Pick<MuseAccountController, 'status' | 'login' | 'logout' | 'details' | 'usage'>
  & Partial<Pick<MuseAccountController, 'computers' | 'verifiedLoginOwner'>>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Private account service; voice coordination is Host-only. */
    museAccount: MuseAccountService
  }
}

/** Host-local evidence only. The fingerprint includes the login revision as well as the credential. */
interface DesktopLoginStamp {
  readonly username: string
  readonly fingerprint: string
}

/** The controller passed by the mounted product plugin. */
export interface MuseAccountServiceOptions {
  readonly controller: AccountOperations
  /** Reads a private identifier of the saved login that changes whenever the saved session is replaced. */
  readonly loginIdentity?: () => Promise<string>
  /** Local login continuity for Desktop authority, separate from the public status notification. */
  readonly desktopLogin?: {
    readonly initial: DesktopLoginStamp | undefined
    readonly observe: () => Promise<DesktopLoginStamp | undefined>
    readonly revoke: () => void
  }
  readonly browserLogin?: Pick<MuseBrowserLogin, 'start' | 'check' | 'cancel'>
  readonly asr?: MuseAsrClient
  readonly models?: Pick<MuseModels, 'refresh'> & Partial<Pick<MuseModels, 'verifyCliLogin'>>
  readonly feedback?: Pick<MuseFeedbackClient, 'submit'>
  readonly remote?: Pick<MuseDesktopRemote, 'refresh' | 'pause'>
  readonly voiceSlots?: Pick<MuseVoiceSlotsClient, 'request'>
  /** Data-station reads and 立即转写 for the 数据 drawer tab; absent where the product does not offer it. */
  readonly data?: Pick<MuseDataStationClient, 'boards' | 'period' | 'stock' | 'rush' | 'collector' | 'work' | 'works'> & MuseRankStation
  /** Administrator reads of company systems, people, usage and model-request records; absent where the product does not offer them. */
  readonly admin?: Pick<MuseAdminConsoleClient, 'systems' | 'people' | 'usage' | 'records'>
  /** The list of the signed-in account's generations from the console's copy; absent where the product does not offer it. */
  readonly generationRecords?: Pick<MuseGenerationRecordsClient, 'records'>
  /** One generation job and links to its outputs from the gateway; absent where the product does not relay generation. */
  readonly generation?: Pick<MuseGenerationClient, 'job' | 'media'>
  /** Owner snapshot reader on a history-only Host. No batch runner is available there. */
  readonly videoBatchHistory?: (id: MuseVideoBatchId, episode?: string) => Promise<MuseVideoBatchReading>
  /** Video batches of this Host, the video models and their estimates; absent where the product does not relay generation. */
  readonly videoBatches?: Pick<MuseVideoBatches, 'view' | 'activity' | 'stop' | 'estimate' | 'models' | 'listing'>
  /** Full administrator grants and removals; absent where the product does not offer them. */
  readonly administrators?: Pick<MuseAdministratorsClient, 'list' | 'prepare' | 'confirm'>
  /** The gateway's connectors (消耗, 剧壳); absent where the product does not offer them. */
  readonly connectors?: Pick<MuseConnectorClient, 'states' | 'pageUrl'>
  /** The copy of the desktop 剧变 token to the gateway's 剧变 connector; absent where the product does not make it. */
  readonly jubianConsole?: Pick<MuseJubianConsoleSync, 'latest'>
  /** The account gateway's money ledger as the signed-in person sees it. */
  readonly credit?: Pick<MuseCreditClient, 'me' | 'summary' | 'wallets' | 'transfers' | 'transfer'>
}

/** A gateway job id or output reference from a caller: a short opaque token, or a fixed refusal. */
function generationToken(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)) throw new MuseGenerationError('invalid-input')
  return value
}

/** MUSE account Remote namespace. The Connection carrier authenticates every call. */
export class MuseAccountService extends TypertRemoteService {
  private readonly identity: MuseAccountServiceOptions['loginIdentity']
  private readonly desktopLogin: MuseAccountServiceOptions['desktopLogin']
  private observedLogin: DesktopLoginStamp | undefined
  private desktopGeneration = 0
  private readonly logger: Context['logger']
  private readonly controller: AccountOperations
  private readonly browserLogin: MuseAccountServiceOptions['browserLogin']
  private readonly asr: MuseAsrClient | undefined
  private readonly models: MuseAccountServiceOptions['models']
  private readonly feedbackClient: Pick<MuseFeedbackClient, 'submit'> | undefined
  private readonly remote: Pick<MuseDesktopRemote, 'refresh' | 'pause'> | undefined
  private readonly voiceSlots: Pick<MuseVoiceSlotsClient, 'request'> | undefined
  private readonly data: MuseAccountServiceOptions['data']
  private readonly admin: MuseAccountServiceOptions['admin']
  private readonly administrators: MuseAccountServiceOptions['administrators']
  private readonly generationRecords: MuseAccountServiceOptions['generationRecords']
  private readonly generation: MuseAccountServiceOptions['generation']
  private readonly videoBatchHistory: MuseAccountServiceOptions['videoBatchHistory']
  private readonly videoBatches: MuseAccountServiceOptions['videoBatches']
  private readonly connectors: MuseAccountServiceOptions['connectors']
  private readonly jubianConsole: MuseAccountServiceOptions['jubianConsole']
  private readonly creditClient: MuseAccountServiceOptions['credit']

  /**
   * @param ctx - Host context owning the service.
   * @param options - Product-home account operations.
   */
  constructor(ctx: Context, options: MuseAccountServiceOptions) {
    super(ctx, 'museAccount')
    this.identity = options.loginIdentity
    this.desktopLogin = options.desktopLogin
    this.observedLogin = options.desktopLogin?.initial
    this.logger = ctx.logger
    this.controller = options.controller
    this.browserLogin = options.browserLogin
    this.asr = options.asr
    this.models = options.models
    this.feedbackClient = options.feedback
    this.remote = options.remote
    this.voiceSlots = options.voiceSlots
    this.data = options.data
    this.admin = options.admin
    this.administrators = options.administrators
    this.generationRecords = options.generationRecords
    this.generation = options.generation
    this.videoBatchHistory = options.videoBatchHistory
    this.videoBatches = options.videoBatches
    this.connectors = options.connectors
    this.jubianConsole = options.jubianConsole
    this.creditClient = options.credit
    ctx.on('muse-account/desktop-refused', () => { void this.confirmLoginAfterRejection() })
  }

  /**
   * Identify the saved Muse login for Host-side consumers that key state per login.
   * @returns A private local identifier that changes when the saved Muse session is replaced.
   */
  async loginIdentity(): Promise<string> {
    if (!this.identity) throw new MuseGatewayError('gateway-unavailable')
    return await this.identity()
  }

  /**
   * Verify the account for a Host-only operation without refreshing models or reading profile or usage data.
   * @returns The owner and login fingerprint, or undefined without a saved login for this origin.
   * @throws MuseGatewayError if this Host lacks the verifier or verification fails.
   */
  async verifiedLoginOwner(): ReturnType<MuseAccountController['verifiedLoginOwner']> {
    if (!this.controller.verifiedLoginOwner) throw new MuseGatewayError('gateway-unavailable')
    return await this.controller.verifiedLoginOwner()
  }

  /**
   * Verify a shared desktop login and its model catalog without writing to the desktop. Local CLI Host only.
   * A MuseCliLogin binds an opaque account key to the verified routes for this turn. Check isCurrent before each
   * dispatch and allowsModel for the selected provider and model. The binding cannot be used as a credential.
   * @returns The local binding. Throws if the account or catalog cannot be verified or the Host is not isolated.
   */
  async verifyCliLogin(): Promise<MuseCliLogin> {
    if (!this.models?.verifyCliLogin) throw new MuseGatewayError('gateway-unavailable')
    return await this.models.verifyCliLogin()
  }

  /**
   * Coordinate a voice registration through the current private Muse account.
   * This Host-only method is deliberately absent from the renderer's Remote interface.
   * @param request - Exact original operation and project/person/life-period identifiers.
   * @param jubianToken - Private provider token for project-access verification.
   * @returns Wire response validated by the Jubian registration consumer.
   */
  async requestVoiceSlot(request: MuseVoiceSlotRequest, jubianToken: string): Promise<unknown> {
    if (!this.voiceSlots) throw new MuseVoiceSlotError('not-configured')
    return await this.voiceSlots.request(request, jubianToken)
  }

  /**
   * The rankings one data-station platform publishes, as the signed-in member.
   * @param platform - Data-station platform.
   * @returns Ranking names and the station's default ranking.
   */
  @Remote('dataBoards')
  async dataBoards(platform: MuseDataPlatform): Promise<MuseDataBoards> {
    return await this.withData(data => data.boards(platform))
  }

  /**
   * One data-station ranking for a day, week or month.
   * @param request - Platform, ranking, period and optional Beijing date.
   * @returns Ranked works with the platform's own metrics.
   */
  @Remote('dataPeriod')
  async dataPeriod(request: MuseDataPeriodRequest): Promise<MuseDataPeriod> {
    return await this.withData(data => data.period(request))
  }

  /**
   * One page of the data station's 储备看板 (Hongguo dramas selected for transcription).
   * @param request - Filter, optional title or ID search and page.
   * @returns The board's counts and one page of dramas with their stage.
   */
  @Remote('dataStock')
  async dataStock(request: MuseDataStockRequest): Promise<MuseDataStock> {
    return await this.withData(data => data.stock(request))
  }

  /**
   * Move one Hongguo drama to the front of the transcription queue; the station records the signed-in member as requester.
   * @param workId - Station work ID (`hongguo:<series id>`).
   * @returns The queued job.
   */
  @Remote('dataRush')
  async dataRush(workId: string): Promise<MuseDataRush> {
    return await this.withData(data => data.rush(workId))
  }

  /**
   * One work as the data station last recorded it, such as a finalized script's original.
   * @param id - Station work ID (`fanqie:<id>`, `hongguo:<id>`, …).
   * @returns The work with its platform metrics, ranking and collection time.
   */
  @Remote('dataWork')
  async dataWork(id: string): Promise<MuseDataWorkDetail> {
    return await this.withData(data => data.work(id))
  }

  /**
   * Search the data station's whole collection (全收录) as the signed-in member.
   * @param request - Optional platform, optional words and page.
   * @returns One page of matching works, newest observation first, and how many match.
   */
  @Remote('dataWorks')
  async dataWorks(request: MuseDataWorksRequest): Promise<MuseDataWorks> {
    return await this.withData(data => data.works(request))
  }

  /**
   * The data station's rank filter choices (数据榜), which the data drawer and the rank card draw their filters from.
   * @returns Categories, platforms in order with their lists, defaults and the longest range.
   */
  @Remote('dataRankOptions')
  async dataRankOptions(): Promise<MuseRankOptions> {
    return await this.withData(data => data.rankOptions())
  }

  /**
   * One data-station rank list (数据榜) as the signed-in member, as the data drawer and the rank card show it.
   * @param filter - Platform, list and category IDs, optional Beijing dates, words and page.
   * @returns One page of the list with what it covers.
   */
  @Remote('dataRank')
  async dataRank(filter: MuseRankFilter): Promise<MuseRankView> {
    return await this.withData(async data => await readRank(data, await data.rankOptions(), filter))
  }

  /**
   * The 绿泡泡 collector's connection to the data station.
   * @returns Its state, label and message.
   */
  @Remote('dataCollector')
  async dataCollector(): Promise<MuseDataCollector> {
    return await this.withData(data => data.collector())
  }

  /**
   * Whether this person's gateway connectors hold a working token, for Settings → Connections → Connectors: 消耗, 剧壳 and the 剧变
   * account token, and the 剧变 billing token where the gateway lists it. The tokens themselves stay on the gateway.
   * @returns The owner's connector states and settings links, discarded when the saved login changes.
   */
  @Remote('connectorStates')
  async connectorStates(): Promise<MuseConnectorStates> {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('muse-connector/forbidden', 'Muse connectors: forbidden', {})
    }
    if (!this.connectors) throw new RemoteError('muse-connector/unavailable', 'Muse connectors: unavailable', {})
    const client = this.connectors
    try {
      const login = await this.identity?.()
      const listed = new Map((await client.states()).map(entry => [entry.id, entry]))
      if (this.identity && login !== await this.identity()) throw new MuseConnectorError('unavailable')
      // The gateway lists the 剧变 billing token only to the owner, who alone may save one.
      return { connectors: MUSE_CONNECTORS.filter(id => id !== 'jubian-billing' || listed.has(id)).map((id: MuseConnectorId) => {
        const entry = listed.get(id)
        return { id, state: entry?.state ?? 'none', page: client.pageUrl(id), ...entry?.reason == null ? {} : { reason: entry.reason } }
      }) }
    } catch (error) {
      const code = error instanceof MuseConnectorError ? error.code
        : error instanceof MuseGatewayError && error.code === 'invalid-credentials' ? 'sign-in-required' : 'unavailable'
      throw new RemoteError(`muse-connector/${code}`, `Muse connectors: ${code}`, {})
    }
  }

  /**
   * The latest copy of the desktop 剧变 token to this person's 剧变 connector on the gateway, after every copy already
   * started has finished. The token itself is never returned.
   * @returns `idle`, `signed-out`, `saved` with what the gateway's test found, or `failed` with the reason.
   */
  @Remote('jubianConsoleSave')
  async jubianConsoleSave(): Promise<MuseJubianConsoleSave> {
    if (!this.jubianConsole) throw new RemoteError('muse-connector/unavailable', 'Muse connectors: unavailable', {})
    return await this.jubianConsole.latest()
  }

  private async withData<Result>(read: (data: NonNullable<MuseAccountServiceOptions['data']>) => Promise<Result>): Promise<Result> {
    try {
      if (!this.data) throw new RemoteError('muse-data/unavailable', 'MUSE data station: unavailable', {})
      return await read(this.data)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const code = museDataFailure(error).code
      throw new RemoteError(`muse-data/${code}`, `MUSE data station: ${code}`, {})
    }
  }

  /**
   * Company services and model routes, as the signed-in administrator.
   * @returns Service states and the last 24 hours of each model route.
   */
  @Remote('adminSystems')
  async adminSystems(): Promise<MuseAdminSystems> {
    return await this.withAdmin(admin => admin.systems())
  }

  /**
   * Company accounts, as the signed-in administrator.
   * @returns Accounts with their department and the leads who manage them.
   */
  @Remote('adminPeople')
  async adminPeople(): Promise<MuseAdminPeople> {
    return await this.withAdmin(admin => admin.people())
  }

  /**
   * Usage, as the signed-in administrator: chat in tokens, paid generation in fen.
   * @param request - Range.
   * @returns Totals, one entry per day, one row per person and one per model.
   */
  @Remote('adminUsage')
  async adminUsage(request: MuseAdminUsageRequest): Promise<MuseAdminUsage> {
    return await this.withAdmin(admin => admin.usage(request))
  }

  /**
   * One page of model requests without prompts or results, as the signed-in administrator.
   * @param request - Range, optional filters and cursor.
   * @returns Request metadata, newest first, and the next page's cursor.
   */
  @Remote('adminRecords')
  async adminRecords(request: MuseAdminRecordsRequest): Promise<MuseAdminRecords> {
    return await this.withAdmin(admin => admin.records(request))
  }

  /**
   * Enabled full administrators and whether the gateway can change the role, as the signed-in administrator.
   * @returns The list, the signed-in account, the owner account and availability.
   */
  @Remote('adminAdministrators')
  async adminAdministrators(): Promise<MuseAdministrators> {
    return await this.withAdministrators(administrators => administrators.list())
  }

  /**
   * A one-time confirmation of one full administrator role change; nothing changes yet.
   * @param request - The account, the role it should have, and the role the page showed.
   * @returns The confirmation and the account it names.
   */
  @Remote('adminPrepareRole')
  async adminPrepareRole(request: MuseAdministratorChangeRequest): Promise<MuseAdministratorConfirmation> {
    return await this.withAdministrators(administrators => administrators.prepare(request))
  }

  /**
   * Make a prepared role change with the administrator password, which is sent once and neither logged nor stored.
   * @param request - The confirmation and the administrator password.
   * @returns The account's role after the change.
   */
  @Remote('adminConfirmRole')
  async adminConfirmRole(request: MuseAdministratorConfirmRequest): Promise<MuseAdministratorChange> {
    return await this.withAdministrators(administrators => administrators.confirm(request))
  }

  /**
   * One page of image and video generations the signed-in account may see, newest first. The console decides whose.
   * @param request - Filters and the previous page's cursor.
   * @returns Rows with output references only, the next page's cursor, and the time range read.
   */
  @Remote('generationJobs')
  async generationJobs(request: MuseGenerationRecordsRequest): Promise<MuseGenerationRecords> {
    return await this.withGenerations(this.generationRecords, records => records.records(request))
  }

  /**
   * One generation job's live state, as the gateway reports it to the signed-in account.
   * @param id - The job's id.
   * @returns Its state, progress where the supplier gives one, error and output references.
   */
  @Remote('generationJob')
  async generationJob(id: string): Promise<MuseGenerationJobView> {
    return await this.withGenerations(this.generation, generation => generation.job(brandString<MuseGenerationJobId>(generationToken(id))))
  }

  /**
   * Links to generation outputs, each for one file and valid at most an hour. They are for showing
   * the outputs now and are never to be kept or shown to a model.
   * @param refs - 1–120 output references.
   * @param size - `thumb` for a small image or a frame, `full` for the file.
   * @returns One item per reference, in order: a link, or the gateway's code and sentence.
   */
  @Remote('generationMedia')
  async generationMedia(refs: readonly string[], size: MuseGenerationMediaSize): Promise<MuseGenerationMediaItem[]> {
    return await this.withGenerations(this.generation,
      generation => generation.media(refs.map(ref => brandString<MuseGenerationRef>(generationToken(ref))), undefined, size))
  }

  /**
   * The video models the gateway offers, with their prices, status and choices.
   * @returns The models, by id.
   */
  @Remote('videoModels')
  async videoModels(): Promise<MuseVideoModelView[]> {
    return await this.withGenerations(this.videoBatches, async batches => [...await batches.models()])
  }

  /**
   * The video models as {@link videoModels} gives them, with the gateway's remark on their resolutions, for a card that shows
   * both. This Host-only method is absent from the renderer's Remote interface.
   * @returns The models, and `resolution_note` when the gateway sent one.
   */
  async videoModelListing(): Promise<{ models: MuseVideoModelView[]; resolution_note?: string }> {
    return await this.withGenerations(this.videoBatches, async (batches) => {
      const listing = await batches.listing()
      return { models: [...listing.models], ...(listing.resolution_note === undefined ? {} : { resolution_note: listing.resolution_note }) }
    })
  }

  /**
   * Save the video settings the person picked for a Bot on a card or in the Bot's details, as `video_settings` set saves the
   * agent's: the defaults a batch uses where it names no model or resolution. This Host-only method is absent from the
   * renderer's Remote interface.
   * @param sessionId - A Session of the Bot whose settings change: its own chat or one of its group Sessions.
   * @param choice - What the person picked; fields left out keep their saved value where the model offers it.
   * @returns The settings as saved.
   * @throws RemoteError `muse-gen/invalid-input` with the person's sentence as `reason` when the gateway does not offer the
   * choice or the Session belongs to no Bot, and `muse-gen/unavailable` when no Bot settings are installed.
   */
  async saveVideoSettings(sessionId: string, choice: MuseVideoSettingsChoice): Promise<MuseVideoSettings> {
    return await this.withGenerations(this.videoBatches, async (batches) => {
      const settings = this.ctx.get('museBotSettings') as MuseBotSettings | undefined
      if (settings === undefined) throw new MuseGenerationError('unavailable')
      const next = videoSettingsToSave(await batches.models(), await settings.get(sessionId, 'video'), choice)
      try { await settings.set(sessionId, 'video', next) }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'bot/not-a-bot') {
          throw new MuseGenerationError('invalid-input', '这个对话不属于任何 Bot，存不了视频设置。')
        }
        throw error
      }
      return next
    })
  }

  /**
   * A new estimate for a video batch that awaits confirmation, with scalar edits; nothing is saved or asked.
   * @param batchId - The awaiting batch, as `video_generate` with `quote` returned it.
   * @param edits - Model, resolution, ratio and an episode range; any other field, such as an older card's sound choice, is ignored.
   * @returns The batch as it would be.
   */
  @Remote('videoEstimate')
  async videoEstimate(batchId: string, edits: MuseVideoEstimateEdits): Promise<MuseVideoBatchReading> {
    return await this.withGenerations(this.videoBatches, async (batches) => {
      const ratio = edits.ratio === undefined ? undefined : generationRatio.options.find(choice => choice === edits.ratio)
      if (edits.ratio !== undefined && ratio === undefined) {
        throw new MuseGenerationError('invalid-input', `画幅只能是 ${generationRatio.options.join('、')}`)
      }
      return await batches.estimate(parseVideoBatchId(batchId), { ...(edits.model === undefined ? {} : { model: edits.model }),
        ...(edits.resolution === undefined ? {} : { resolution: edits.resolution }), ...(ratio === undefined ? {} : { ratio }),
        ...(edits.from_episode === undefined ? {} : { from_episode: edits.from_episode }),
        ...(edits.to_episode === undefined ? {} : { to_episode: edits.to_episode }) })
    })
  }

  /**
   * One video batch of this Host: progress by episode, estimate and spending, and why it stopped; with an
   * episode, that episode's shots and their output references.
   * @param batchId - The batch.
   * @param episode - An episode label, for its shots.
   * @returns The batch, identifiers and references only.
   */
  @Remote('videoBatch')
  async videoBatch(batchId: string, episode?: string): Promise<MuseVideoBatchReading> {
    if (this.videoBatchHistory !== undefined) {
      return await this.withGenerations(this.videoBatchHistory, read => read(parseVideoBatchId(batchId), episode))
    }
    return await this.withGenerations(this.videoBatches, batches => Promise.resolve(batches.view(parseVideoBatchId(batchId), episode)))
  }

  /**
   * The video batches the given conversations confirmed, as a Bot or group page's background bubble shows them: running
   * and interrupted batches, and a batch that stopped early other than by the person until `videoBatchStoppedShownMs`
   * after it ended.
   * @param sessionIds - The page's conversations.
   * @returns At most 20 batches, newest first, and how many more match.
   */
  @Remote('videoBatchActivity')
  async videoBatchActivity(sessionIds: readonly SessionId[]): Promise<MuseVideoBatchActivities> {
    return await this.withGenerations(this.videoBatches, batches => Promise.resolve(batches.activity(new Set(sessionIds))))
  }

  /**
   * Stop a video batch for the person, as `video_batch` stop does: a running batch submits nothing new and follows its
   * in-flight shots to their end, an interrupted one follows its in-flight shots, and an awaiting one is dropped. The
   * confirming conversation is told when the batch ends.
   * @param batchId - The batch.
   * @returns Completion after the stop is saved.
   */
  @Remote('videoBatchStop')
  async videoBatchStop(batchId: string): Promise<void> {
    await this.withGenerations(this.videoBatches, async (batches) => { await batches.stop(parseVideoBatchId(batchId)) })
  }

  private async withGenerations<Client, Result>(client: Client | undefined, read: (client: Client) => Promise<Result>): Promise<Result> {
    // The saved login is the owner's: another person using this Muse does not read with it.
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('muse-gen/forbidden', 'MUSE generations: forbidden', {})
    if (client === undefined) throw new RemoteError('muse-gen/not-offered', 'MUSE generations: not-offered', {})
    try {
      return await read(client)
    } catch (error) {
      const { code, reason } = error instanceof MuseGenerationError ? error : museGenerationRecordsFailure(error)
      throw new RemoteError(`muse-gen/${code}`, `MUSE generations: ${code}`, reason === undefined ? {} : { reason })
    }
  }

  private async withAdministrators<Result>(change: (administrators: NonNullable<MuseAccountServiceOptions['administrators']>) => Promise<Result>): Promise<Result> {
    // The saved login is the owner's: another person using this Muse does not change roles with it.
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('muse-admin/administrator-required', 'MUSE administrators: administrator-required', {})
    if (!this.administrators) throw new RemoteError('muse-admin/unavailable', 'MUSE administrators: unavailable', {})
    try {
      return await change(this.administrators)
    } catch (error) {
      const code = museAdministratorFailure(error).code
      throw new RemoteError(`muse-admin/${code}`, `MUSE administrators: ${code}`, {})
    }
  }

  private async withAdmin<Result>(read: (admin: NonNullable<MuseAccountServiceOptions['admin']>) => Promise<Result>): Promise<Result> {
    try {
      // The saved login is the owner's: another person using this Muse does not read the company with it.
      if (principalOf(this.ctx.invocation) !== undefined) throw new MuseAdminError('administrator-required')
      if (!this.admin) throw new RemoteError('muse-admin/unavailable', 'MUSE admin console: unavailable', {})
      return await read(this.admin)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const code = museAdminFailure(error).code
      throw new RemoteError(`muse-admin/${code}`, `MUSE admin console: ${code}`, {})
    }
  }

  /**
   * Submit one explicitly authored remark to the signed-in Muse account's inbox.
   * @param request - Target, category, note and optional related-excerpt choice.
   * @returns A confirmed durable inbox receipt, without a cookie or transcript.
   */
  @Remote('feedback')
  async feedback(request: MuseFeedbackRequest): Promise<MuseFeedbackReceipt> {
    try {
      if (!this.feedbackClient) throw new MuseFeedbackError('unavailable')
      return await this.feedbackClient.submit(request)
    } catch (error) {
      const code = error instanceof MuseFeedbackError ? error.code : 'unavailable'
      throw new RemoteError(`muse-feedback/${code}`, `MUSE feedback: ${code}`, {})
    }
  }

  /**
   * Submit audio through the current MUSE account; Host callers retain the job ID.
   * @param file - Local audio created from the authorized media.
   * @param id - Persisted idempotency UUID.
   * @param sha256 - SHA-256 digest of the audio.
   * @param language - Recognition language.
   * @param purpose - Receipt-bound use; omit only for a legacy receipt without a purpose.
   * @param signal - Cancellation of the local upload, without cancelling an accepted gateway task.
   * @param service - Recognition service to run instead of the purpose's route; the persisted choice of the receipt.
   * @param expectedLogin - Host-only login fingerprint from the approval for this upload.
   * @returns Account-scoped task status without session or provider credentials.
   */
  async submitAudio(file: string, id: string, sha256: string, language: 'zh' | 'auto', purpose?: MuseAsrPurpose, signal?: AbortSignal,
    service?: MuseAsrServiceVersion, expectedLogin?: string): Promise<MuseAsrJob> {
    if (!this.asr) throw new Error('MUSE cloud transcription is unavailable in this Host')
    return await this.asr.submit(file, id, sha256, language, purpose, signal, service, expectedLogin)
  }

  /**
   * List the transcription services this account's gateway can run and what each costs per audio hour.
   * @param signal - Cancellation of this request.
   * @returns The services, the default service and the service each purpose routes to.
   */
  async audioServices(signal?: AbortSignal): Promise<MuseAsrServiceListing> {
    if (!this.asr) throw new Error('MUSE cloud transcription is unavailable in this Host')
    return await this.asr.services(signal)
  }

  /**
   * Query a previously submitted transcription without making another paid submission.
   * @param id - Persisted idempotency UUID.
   * @param signal - Cancellation of this status request.
   * @returns Task state and timed segments when complete.
   */
  async audioStatus(id: string, signal?: AbortSignal): Promise<MuseAsrJob> {
    if (!this.asr) throw new Error('MUSE cloud transcription is unavailable in this Host')
    return await this.asr.get(id, signal)
  }

  /**
   * Read the saved identity for Host tools without refreshing Desktop consumers.
   * @returns Current local account state without credentials.
   */
  async readLocalStatus(): Promise<MuseAccountStatus> {
    try { return await this.controller.status() }
    catch (error) { throw remoteFailure(error) }
  }

  /**
   * The signed-in person's money from the account gateway's ledger. A late balance for a replaced login fails with
   * `muse-credit/login-changed`. A denied read fails with `muse-credit/forbidden`. Neither is retried.
   * @returns Total, used and left in fen, the lead who adds money, spending by kind and the last week's pace.
   */
  @Remote('credit')
  async credit(): Promise<MuseCreditMe> {
    try { return await this.ledger().me() }
    catch (error) { throw creditRemoteFailure(error, 'credit') }
  }

  /**
   * What the signed-in account spent over a range on every device, chat included, for the settings usage page.
   * @param range - Start and end in ms.
   * @returns Total and chat fen and the range the ledger counted.
   */
  @Remote('creditSpent')
  async creditSpent(range: MuseCreditSpentRequest): Promise<MuseCreditSpent> {
    try {
      const summary = await this.ledger().summary({ by: 'kind', who: 'me', from: range.from, to: range.to })
      const fen = (rows: MuseCreditSummary['rows']): number => rows.reduce((total, row) => total + row.fen, 0)
      return { fen: fen(summary.rows), chatFen: fen(summary.rows.filter(row => row.key === 'chat')), from: summary.from, to: summary.to }
    } catch (error) { throw creditRemoteFailure(error, 'creditSpent') }
  }

  /**
   * Spending totals within the signed-in person's reach. Host only; failures keep their `MuseCreditError` code and sentence.
   * @param query - Grouping, whom it covers (`me`, an account, `group:<lead>`, `dept:<id>`, `all`) and an optional range in ms.
   * @param signal - Caller cancellation.
   * @returns One row per kind, model, Bot, day or account.
   */
  async creditSummary(query: { readonly by: MuseCreditSummary['by']; readonly who?: MuseCreditWho; readonly from?: number; readonly to?: number },
    signal?: AbortSignal): Promise<MuseCreditSummary> {
    return await this.ledger().summary(query, signal)
  }

  /**
   * The wallets the signed-in person may move money between, with names for people. Host only.
   * @param signal - Caller cancellation.
   * @returns The ledger mode and the wallets.
   */
  async creditWallets(signal?: AbortSignal): Promise<MuseCreditWallets> {
    return await this.ledger().wallets(signal)
  }

  /**
   * The newest transfers into or out of one wallet the signed-in person may read. Host only.
   * @param wallet - Wallet id; omission reads the person's own.
   * @param signal - Caller cancellation.
   * @param expectedLogin - Original login identifier when recovering a transfer receipt.
   * @returns Up to 50 transfers, newest first.
   */
  async creditTransfers(wallet: string | undefined, signal?: AbortSignal, expectedLogin?: string): Promise<MuseCreditTransfers> {
    return await this.ledger().transfers(wallet, signal, expectedLogin)
  }

  /**
   * Move money within the signed-in person's reach, booked as done through Muse. Host only and never a Remote method:
   * only Host code that has checked who asked may call it. Sent once; a lost answer is `uncertain`.
   * @param request - Request id, original login, wallets, whole fen and an optional reason.
   * @param signal - Caller cancellation.
   * @returns The legs booked and both wallets afterwards.
   */
  async creditTransfer(request: MuseCreditTransferRequest, signal?: AbortSignal): Promise<MuseCreditTransferResult> {
    return await this.ledger().transfer(request, signal)
  }

  private ledger(): NonNullable<MuseAccountServiceOptions['credit']> {
    if (!this.creditClient) throw new MuseCreditError('not-configured')
    return this.creditClient
  }

  /**
   * Read the stored identity or confirm it with the gateway.
   * @param request - Whether to verify the cookie online.
   * @returns A browser-safe status without a cookie.
   */
  @Remote('status')
  async status(request: MuseAccountStatusRequest): Promise<MuseAccountStatus> {
    const generation = this.desktopGeneration
    try {
      const before = await this.desktopLogin?.observe()
      const status = await this.controller.status(request)
      await this.accountChanged(status, { generation, before, verify: request.verify === true })
      await this.refreshConsumers('status')
      return status
    } catch (error) {
      if (generation === this.desktopGeneration) this.revokeDesktopLogin()
      throw remoteFailure(error)
    }
  }

  /**
   * Confirm the saved login once after the gateway refused the desktop connection.
   * A login the gateway no longer accepts is removed and reported as expired, which also detaches the connection and announces
   * the account change; a login it still accepts stays saved and the refused connection stays stopped until the next sign-in or restart.
   * A failed confirmation is logged and leaves the saved login unchanged.
   */
  private async confirmLoginAfterRejection(): Promise<void> {
    try { await this.status({ verify: true }) }
    catch (error) { this.logger.warn('Muse login could not be confirmed after the desktop connection was refused', error) }
  }

  /**
   * Read profile and assigned groups for the saved Muse login; legacy gateways also return token usage.
   * @param request - Usage period and page for legacy gateways; omission of fields selects gateway defaults.
   * @returns Validated current-account data without credentials or model content.
   */
  @Remote('details')
  async details(request: MuseAccountDetailsRequest): Promise<MuseAccountDetails> {
    try { return await this.controller.details(request) }
    catch (error) { throw remoteFailure(error) }
  }

  /**
   * Read one account-data-v1 usage page for the saved Muse login, apart from {@link details}.
   * @param request - Usage period, range and cursor; omission of fields selects gateway defaults.
   * @returns Validated relay usage without credentials or model content.
   */
  @Remote('usage')
  async usage(request: MuseAccountDetailsRequest): Promise<MuseAccountRelayUsage> {
    try { return await this.controller.usage(request) }
    catch (error) { throw remoteFailure(error) }
  }

  /**
   * Read the owner's linked computers without connecting or registering this Host.
   * @returns Current-account display metadata, or a bounded error if access or the read failed.
   */
  @Remote('computers')
  async computers(): Promise<MuseAccountComputers> {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('muse-account/not-owner', 'Only the owner can view linked computers', {})
    }
    try {
      if (!this.controller.computers) throw new MuseGatewayError('gateway-unavailable')
      return await this.controller.computers()
    } catch (error) { throw remoteFailure(error) }
  }

  /**
   * Sign in using UI-submitted credentials; registration requires an explicit choice.
   * @param request - Username, password and registration choice.
   * @returns The confirmed account identity and actual outcome, without credentials; post-login refresh failures do not replace it.
   */
  @Remote('login')
  async login(request: MuseAccountLoginRequest): Promise<MuseAccountLoginResult> {
    try {
      await this.browserLogin?.cancel()
      const result = await this.controller.login(request)
      await this.accountChanged(result.status)
      await this.refreshConsumers('login')
      return result
    } catch (error) {
      throw remoteFailure(error)
    }
  }

  /**
   * End and forget the current account session.
   * @returns Signed-out status after the gateway accepts the logout.
   */
  @Remote('logout')
  async logout(): Promise<MuseAccountStatus> {
    try {
      await this.browserLogin?.cancel()
      await this.remote?.pause()
      const status = await this.controller.logout()
      await this.accountChanged(status)
      await this.models?.refresh()
      return status
    } catch (error) {
      throw remoteFailure(error)
    }
  }

  private accountIdentity: string | undefined

  private revokeDesktopLogin(): void {
    this.desktopGeneration++
    this.observedLogin = undefined
    this.desktopLogin?.revoke()
  }

  private async accountChanged(status: MuseAccountStatus, observation?: {
    generation: number
    before: DesktopLoginStamp | undefined
    verify: boolean
  }): Promise<void> {
    // Explicit login and logout always revoke, even for another login with the same username.
    // A late status of a superseded login cannot replace or revoke the new login's baseline.
    if (this.desktopLogin !== undefined) {
      if (observation === undefined) this.revokeDesktopLogin()
      const generation = observation?.generation ?? this.desktopGeneration
      const after = status.state === 'signed-in' ? await this.desktopLogin.observe() : undefined
      if (generation !== this.desktopGeneration) return
      const confirmed = status.state === 'signed-in' && after !== undefined && after.username === status.username
        && (observation?.verify !== true || status.verified)
      if (observation !== undefined) {
        const { before } = observation
        const same = confirmed && before?.username === after.username && this.observedLogin?.username === after.username
          && before.fingerprint === after.fingerprint && this.observedLogin.fingerprint === after.fingerprint
        if (!same) this.revokeDesktopLogin()
      }
      this.observedLogin = confirmed ? after : undefined
    }
    // Keep the public first-status notification credential-free and independent of Desktop revocation.
    const identity = status.state === 'signed-in' ? status.username : ''
    if (observation !== undefined && identity === this.accountIdentity) return
    this.accountIdentity = identity
    try { this.ctx.emit('muse-account/session-changed') }
    catch (error) { this.logger.warn('Muse account observer failed', error) }
  }

  private async refreshConsumers(phase: 'status' | 'login'): Promise<void> {
    const context = phase === 'status'
      ? 'while reading account status; the saved account state remains authoritative.'
      : 'after login; the saved account remains signed in.'
    try { await this.remote?.refresh() }
    catch (error) { this.logger.warn(`Muse desktop connection refresh failed ${context}`, error) }
    try { await this.models?.refresh() }
    catch (error) { this.logger.warn(`Muse model catalog refresh failed ${context}`, error) }
  }

  /**
   * Start browser approval for this Desktop Host.
   * @returns A browser approval URL and matching code, without its redemption secret.
   */
  @Remote('startBrowserLogin')
  async startBrowserLogin(): Promise<MuseBrowserLoginAttempt> {
    try {
      if (this.browserLogin === undefined) throw new MuseGatewayError('gateway-unavailable')
      return await this.browserLogin.start()
    } catch (error) { throw remoteFailure(error) }
  }

  /**
   * Complete an approved login and refresh account consumers.
   * @param id - Attempt owned by this Host.
   * @returns Pending or terminal browser-safe state after local session persistence.
   */
  @Remote('checkBrowserLogin')
  async checkBrowserLogin(id: MuseBrowserLoginId): Promise<MuseBrowserLoginResult> {
    try {
      if (this.browserLogin === undefined) throw new MuseGatewayError('gateway-unavailable')
      const result = await this.browserLogin.check(id)
      if (result.state === 'signed-in') { await this.accountChanged(result.status); await this.refreshConsumers('login') }
      return result
    } catch (error) { throw remoteFailure(error) }
  }

  /**
   * Cancel an unredeemed approval and read the account after any already-running commit settles.
   * @param id - Exact attempt to cancel.
   * @returns Current local account state.
   */
  @Remote('cancelBrowserLogin')
  async cancelBrowserLogin(id: MuseBrowserLoginId): Promise<MuseAccountStatus> {
    try {
      await this.browserLogin?.cancel(id)
      return await this.controller.status()
    } catch (error) { throw remoteFailure(error) }
  }
}

/** A money ledger failure as one of the fixed `muse-credit/*` codes; any other failure reads as `unavailable`. */
function creditRemoteFailure(error: unknown, method: 'credit' | 'creditSpent'): RemoteError {
  const known = error instanceof MuseCreditError ? error.code : 'unavailable'
  const code = known === 'sign-in-required' || known === 'not-configured' || known === 'rate-limited' || known === 'invalid-response'
    || (method === 'credit' && (known === 'forbidden' || known === 'login-changed'))
    ? known : 'unavailable'
  return new RemoteError(`muse-credit/${code}`, `Muse money ledger: ${code}`, {})
}

/** Bound all failure text so an upstream response or file error cannot quote a secret. */
function remoteFailure(error: unknown): RemoteError {
  if (error instanceof MuseAccountInputError) {
    return new RemoteError('muse-account/invalid-input', 'MUSE account fields are invalid', {})
  }
  if (error instanceof MuseGatewayError) {
    switch (error.code) {
      case 'invalid-credentials':
      case 'username-taken':
        return new RemoteError('muse-account/invalid-credentials', 'MUSE username or password was rejected', {})
      case 'rate-limited':
        return new RemoteError('muse-account/rate-limited', 'MUSE account requests are temporarily limited', {})
      case 'registration-disabled':
        return new RemoteError('muse-account/registration-disabled', 'MUSE registration is unavailable', {})
      case 'account-not-allowed':
        return new RemoteError('muse-account/account-not-allowed', 'MUSE account is not the one this host accepts', {})
      case 'gateway-unavailable':
        return new RemoteError('muse-account/gateway-unavailable', 'MUSE account gateway is unavailable', {})
      case 'gateway-rejected':
        return new RemoteError('muse-account/gateway-rejected', 'MUSE account gateway rejected the request', {})
      case 'unsupported-period':
        return new RemoteError('muse-account/unsupported-period', 'MUSE account usage period is unavailable', {})
    }
  }
  return new RemoteError('muse-account/storage-failed', 'MUSE account session could not be read or updated', {})
}
