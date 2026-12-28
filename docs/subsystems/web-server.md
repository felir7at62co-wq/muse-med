# HTTP Server

English | [中文](web-server.zh.md)

[dsh-host-webserver](../../packages/host/webserver) is the browser HTTP carrier for the GUI host: one `node:http` server — `node:https` when `tls` is configured — providing `ctx.webServer`, a named-route registry, optional gzip response compression, index.html transform callbacks, and one fallback, a handler or a resource, that a plugin may claim. It is not part of the agent loop and not a capability seam; its only harness concept is the Peer an index render speaks for, and another plugin registers every feature route, including the `/api` bridge, plugin bundles, and the HMR event stream ([layering reference](../../packages/boot/app-boot/README.md)). It serves browsers only: Electron loads the built files over `file://` and sends fetch requests through an IPC bridge instead of this server.

Source: [`packages/host/webserver/src/index.ts`](../../packages/host/webserver/src/index.ts)

## Routes

```ts type-equiv
/** Route match kind: 'exact' matches the pathname verbatim; 'prefix' p matches p and p/<anything>. */
type WebRouteKind = 'exact' | 'prefix'
```

```ts type-equiv
/** One named route registration. */
interface WebRoute {
  kind: WebRouteKind
  /** Absolute pathname, no trailing slash. */
  path: string
  /** Owns the full response lifecycle (may hold the response open, e.g. SSE). */
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}
```

```ts type-equiv
/**
 * Answers one GET or HEAD request with a Fetch response. An HTTP request
 * arrives without a Peer and carries the client's headers; an in-process
 * {@link WebServer.readResource} read passes the Peer its caller admitted.
 */
type WebResource = (request: Request, peer?: PeerScope) => Promise<Response>
```

```ts type-equiv
/** One named route answered by a resource instead of a handler. */
interface WebResourceRoute {
  kind: WebRouteKind
  /** Absolute pathname, no trailing slash. */
  path: string
  /** Answers HTTP GET and HEAD requests and in-process reads. */
  resource: WebResource
}
```

Match order is fixed: exact table first, then longest matching prefix, then the registered fallback. Registration order carries no request-facing semantics — named routes are composed to be disjoint, and the fallback seat answers anything no named route claims; one owner only, a second registration throws. The shipped Web composition claims the seat with [`dsh-host-frontend-static`](../../packages/host/frontend-static/src/index.ts), the SPA dist server with locked semantics: Connection authenticates the dist root and configured index before their HTML is read; non-index assets remain public; non-GET/HEAD is 405, traversal outside the dist root is 403, existing files are served directly, absent or non-file targets are empty 404 responses, and unknown extensions ship as octet-stream.

A route or the fallback may give a resource, a function from a Fetch `Request` to a `Response`, instead of a handler. HTTP `GET` and `HEAD` requests reach it without a Peer, and `readResource(request, peer)` reads it in process for the Peer its caller admitted; a read follows the same match order but reaches only resources, so a route that returns owner-private data or performs an action stays a handler even when it answers `GET`.

<a id="config"></a>

## Config

```ts type-equiv
/** Web server listen, TLS, and response-compression config. */
interface Config {
  /**
   * Listen address: a concrete IPv4 or IPv6 literal of one local interface,
   * for example the container's own Pod address from `hostname -i`. A loopback
   * literal (any address in 127/8, `::1`, or a mapped form of either) keeps the
   * server on this machine; any other literal serves the network that address
   * belongs to, over plain HTTP unless `tls` is set. The unspecified address —
   * IPv4 any, IPv6 any, and the IPv4-mapped forms of IPv4 any — is rejected at
   * load: it would expose the port on every interface at once.
   */
  host: string
  /** Listen port; zero requests an OS-assigned port. */
  port: number
  /**
   * Serve HTTPS with this certificate and key instead of plain HTTP. Both files
   * are read once, before the listener binds: an unreadable or empty file,
   * invalid PEM, or a key that does not match the certificate rejects
   * initialization rather than falling back to HTTP. The material is never
   * re-read, so replacing a certificate takes a reload. Omitted or null listens
   * over plain HTTP.
   */
  tls?: TlsConfig
  /** Response compression for socket-backed HTTP requests. @default 'none' */
  compression?: 'none' | 'gzip'
  /** Gzip DEFLATE level from 0 through 9. @default 1 */
  compressionLevel?: number
  /** Minimum known response length eligible for gzip; unknown-length streams are eligible. @default 1024 */
  compressionThresholdBytes?: number
}
```

```ts type-equiv
/**
 * TLS material for the HTTPS listener: one certificate chain file and the
 * private key file it pairs with. Both hold PEM text and both resolve against
 * the process working directory.
 */
interface TlsConfig {
  /** Certificate chain file, leaf certificate first, PEM, no passphrase. */
  certFile: string
  /** Private key file for the chain's leaf certificate; unencrypted PEM. */
  keyFile: string
}
```

No composition can bind every interface at once: the unspecified address is rejected at load. The exported `isWildcardHost` and `isLoopbackHost` classify a bind address from its parsed value, and an IPv6 `%zone` is kept for `listen` while classification reads the address alone. The carrier owns no authentication or Origin policy, and it serves plain HTTP unless `tls` supplies a certificate and key. `compression` defaults to `none`; the shipped Web bundle selects gzip level 1 with a 1024-byte threshold. The shipped `dsh web` command selects loopback by default and accepts one concrete `--host` address, warning at startup when a non-loopback bind serves plain HTTP; its Connection plugin supplies Host/Origin checks plus browser-session authentication for every Host API route and stream, and the bind address plus `--trusted-host` govern which browser Host is accepted; `--public-url` changes only the advertised URL. Other compositions own their bind and route-authentication policy. The dist location is an assembly fact of the frontend plugin that claims the seat.

## The service

`WebServer` (`ctx.webServer`) listens immediately on activation; a listen failure (EADDRINUSE…) rejects initialization, and the boot process reports the failed fiber. The `tls` pair is read once before the listener binds, and an unreadable, empty, or mismatched pair rejects initialization the same way instead of falling back to HTTP. `register(route)` adds one named route and returns its disposer; a duplicate `(kind, path)` throws because route patterns are a composition-level contract and a collision is a misconfiguration. Gzip wraps eligible socket-backed responses inside the server, so handlers keep direct `ServerResponse` ownership, and a resource hands the service a `Response` to write back. Existing content encodings, `Cache-Control: no-transform`, ranges, SSE, ZIP, and the packaged `.gz` Worker image remain identity responses. `collectIndexInjections(peer)` gathers structured `IndexInjection` rows over one `webserver/index-inject` emit that passes the Peer the page speaks for, and `renderIndex(html, peer)` renders them into successful root and configured index responses before applying the raw `tapIndex(transform)` escape-hatch transforms in registration order; [dsh-client-modules](../../packages/client/modules) answers the event with the boot manifest rows. `port` reads the listening port, including the port assigned by the OS when `config.port` is 0, and `protocol` reports the scheme the listener serves (`http:` or `https:`).

A request whose handling throws (a malformed %-escape hitting `decodeURIComponent`, a client dropping mid-body) is logged as a warning and answered 400 — or the socket destroyed when headers are already out — never a process exit. Disposal pairs `close()` with `closeAllConnections()` because a handler may hold its response open (SSE) and such connections never end on their own; without the force-close, teardown would hang. A TLS socket counts as a connection only after its handshake, so the server tracks raw TLS sockets beside upgraded ones and destroys both at disposal. The package never prints: the URL line belongs to the shell. Per-package operational detail, including the dev-mode bundle watch pipeline, stays in the [README](../../packages/host/webserver/README.md).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxconnection--hostconnectionhandle"></a>

### `ctx.connection` — `HostConnectionHandle`

Host `ctx.connection` members consumed by transport-independent adapters.

```ts cordis-catalog
/**
 * Compose exact Fetch routes and the shared-channel RPC interceptor.
 * @param channel - shared channel mounted by Connection.
 * @returns Fetch handler for trusted, authenticated requests.
 */
createSharedFetchHandler(channel: '/api'): ConnectionFetchHandler

/**
 * Apply Connection's Host/Origin checks and browser authentication to
 * another Web route.
 * @param request - request headers from the HTTP or upgrade request.
 * @returns rejection status, or undefined when the route may accept the request.
 */
requestRejection(request: ConnectionTrustRequest): ConnectionRequestRejection

/**
 * Admit an HTTP request against its signed browser or API credential and live Peer.
 * @param request - request headers from the HTTP or upgrade request.
 * @returns the credential's Peer, or the rejection status.
 */
admit(request: ConnectionTrustRequest): PeerAdmission

/**
 * Create an independent in-process Peer, disposed with the Context that read `ctx.connection`.
 * @param options - fixed principal and optional interaction participation (default `answer`).
 * @returns a new Peer distinct from every other Peer.
 */
createPeer(options: { readonly principal: Principal; readonly interactions?: 'answer' | 'none' }): PeerScope

/**
 * Claim a physical socket for an API Peer; browser sockets share their owner Peer.
 * @param request - authenticated upgrade request headers.
 * @returns the Peer and idempotent release, or 409 for duplicate API ownership.
 * The carrier releases on socket termination or failed upgrade; release removes
 * API admission synchronously without cancelling independent HTTP calls.
 */
admitConnection(request: ConnectionTrustRequest): ConnectionAdmission

/**
 * Authenticate one frontend index request, owning a token redirect or 401.
 * The cookie this mints is `Secure` when the mounted Web carrier serves TLS,
 * which only that listener's protocol decides.
 * @param request - root or configured-index HTTP request.
 * @param response - response owned when the result is false.
 * @returns true only when the frontend may serve index.html.
 */
authorizeIndex(request: ConnectionIndexRequest, response: ConnectionIndexResponse): boolean

/**
 * Add the fresh process token to an ordinary Web application URL.
 * @param baseUrl - clean application URL whose authority and mount are preserved.
 * @returns tokenized URL for initial login; a mount proxy strips its prefix before {@link authorizeIndex}.
 */
authenticatedUrl(baseUrl: string): string

/**
 * Bind a private native shell to its own Peer through the single-use index exchange.
 * @param baseUrl - loopback application URL.
 * @returns the launch URL to deliver exclusively through the shell's private IPC channel.
 */
authenticatedDesktopUrl(baseUrl: string): string
```

Types: [Principal](typert.md)

Source: [`packages/client/connection/src/rpc.ts`](../../packages/client/connection/src/rpc.ts)

<a id="ctxmuseaccount--museaccountservice"></a>

### `ctx.museAccount` — `MuseAccountService`

MUSE account Remote namespace. The Connection carrier authenticates every call.

```ts cordis-catalog
/**
 * Identify the saved Muse login for Host-side consumers that key state per login.
 * @returns A private local identifier that changes when the saved Muse session is replaced.
 */
async loginIdentity(): Promise<string>

/**
 * Verify the account for a Host-only operation without refreshing models or reading profile or usage data.
 * @returns The owner and login fingerprint, or undefined without a saved login for this origin.
 * @throws MuseGatewayError if this Host lacks the verifier or verification fails.
 */
async verifiedLoginOwner(): ReturnType<MuseAccountController['verifiedLoginOwner']>

/**
 * Verify a shared desktop login and its model catalog without writing to the desktop. Local CLI Host only.
 * A MuseCliLogin binds an opaque account key to the verified routes for this turn. Check isCurrent before each
 * dispatch and allowsModel for the selected provider and model. The binding cannot be used as a credential.
 * @returns The local binding. Throws if the account or catalog cannot be verified or the Host is not isolated.
 */
async verifyCliLogin(): Promise<MuseCliLogin>

/**
 * Coordinate a voice registration through the current private Muse account.
 * This Host-only method is deliberately absent from the renderer's Remote interface.
 * @param request - Exact original operation and project/person/life-period identifiers.
 * @param jubianToken - Private provider token for project-access verification.
 * @returns Wire response validated by the Jubian registration consumer.
 */
async requestVoiceSlot(request: MuseVoiceSlotRequest, jubianToken: string): Promise<unknown>

/**
 * The rankings one data-station platform publishes, as the signed-in member.
 * @param platform - Data-station platform.
 * @returns Ranking names and the station's default ranking.
 */
@Remote('dataBoards') async dataBoards(platform: MuseDataPlatform): Promise<MuseDataBoards>

/**
 * One data-station ranking for a day, week or month.
 * @param request - Platform, ranking, period and optional Beijing date.
 * @returns Ranked works with the platform's own metrics.
 */
@Remote('dataPeriod') async dataPeriod(request: MuseDataPeriodRequest): Promise<MuseDataPeriod>

/**
 * One page of the data station's 储备看板 (Hongguo dramas selected for transcription).
 * @param request - Filter, optional title or ID search and page.
 * @returns The board's counts and one page of dramas with their stage.
 */
@Remote('dataStock') async dataStock(request: MuseDataStockRequest): Promise<MuseDataStock>

/**
 * Move one Hongguo drama to the front of the transcription queue; the station records the signed-in member as requester.
 * @param workId - Station work ID (`hongguo:<series id>`).
 * @returns The queued job.
 */
@Remote('dataRush') async dataRush(workId: string): Promise<MuseDataRush>

/**
 * One work as the data station last recorded it, such as a finalized script's original.
 * @param id - Station work ID (`fanqie:<id>`, `hongguo:<id>`, …).
 * @returns The work with its platform metrics, ranking and collection time.
 */
@Remote('dataWork') async dataWork(id: string): Promise<MuseDataWorkDetail>

/**
 * Search the data station's whole collection (全收录) as the signed-in member.
 * @param request - Optional platform, optional words and page.
 * @returns One page of matching works, newest observation first, and how many match.
 */
@Remote('dataWorks') async dataWorks(request: MuseDataWorksRequest): Promise<MuseDataWorks>

/**
 * The data station's rank filter choices (数据榜), which the data drawer and the rank card draw their filters from.
 * @returns Categories, platforms in order with their lists, defaults and the longest range.
 */
@Remote('dataRankOptions') async dataRankOptions(): Promise<MuseRankOptions>

/**
 * One data-station rank list (数据榜) as the signed-in member, as the data drawer and the rank card show it.
 * @param filter - Platform, list and category IDs, optional Beijing dates, words and page.
 * @returns One page of the list with what it covers.
 */
@Remote('dataRank') async dataRank(filter: MuseRankFilter): Promise<MuseRankView>

/**
 * The 绿泡泡 collector's connection to the data station.
 * @returns Its state, label and message.
 */
@Remote('dataCollector') async dataCollector(): Promise<MuseDataCollector>

/**
 * Whether this person's gateway connectors hold a working token, for Settings → Connections → Connectors: 消耗, 剧壳 and the 剧变
 * account token, and the 剧变 billing token where the gateway lists it. The tokens themselves stay on the gateway.
 * @returns The owner's connector states and settings links, discarded when the saved login changes.
 */
@Remote('connectorStates') async connectorStates(): Promise<MuseConnectorStates>

/**
 * The latest copy of the desktop 剧变 token to this person's 剧变 connector on the gateway, after every copy already
 * started has finished. The token itself is never returned.
 * @returns `idle`, `signed-out`, `saved` with what the gateway's test found, or `failed` with the reason.
 */
@Remote('jubianConsoleSave') async jubianConsoleSave(): Promise<MuseJubianConsoleSave>

/**
 * Company services and model routes, as the signed-in administrator.
 * @returns Service states and the last 24 hours of each model route.
 */
@Remote('adminSystems') async adminSystems(): Promise<MuseAdminSystems>

/**
 * Company accounts, as the signed-in administrator.
 * @returns Accounts with their department and the leads who manage them.
 */
@Remote('adminPeople') async adminPeople(): Promise<MuseAdminPeople>

/**
 * Usage, as the signed-in administrator: chat in tokens, paid generation in fen.
 * @param request - Range.
 * @returns Totals, one entry per day, one row per person and one per model.
 */
@Remote('adminUsage') async adminUsage(request: MuseAdminUsageRequest): Promise<MuseAdminUsage>

/**
 * One page of model requests without prompts or results, as the signed-in administrator.
 * @param request - Range, optional filters and cursor.
 * @returns Request metadata, newest first, and the next page's cursor.
 */
@Remote('adminRecords') async adminRecords(request: MuseAdminRecordsRequest): Promise<MuseAdminRecords>

/**
 * Enabled full administrators and whether the gateway can change the role, as the signed-in administrator.
 * @returns The list, the signed-in account, the owner account and availability.
 */
@Remote('adminAdministrators') async adminAdministrators(): Promise<MuseAdministrators>

/**
 * A one-time confirmation of one full administrator role change; nothing changes yet.
 * @param request - The account, the role it should have, and the role the page showed.
 * @returns The confirmation and the account it names.
 */
@Remote('adminPrepareRole') async adminPrepareRole(request: MuseAdministratorChangeRequest): Promise<MuseAdministratorConfirmation>

/**
 * Make a prepared role change with the administrator password, which is sent once and neither logged nor stored.
 * @param request - The confirmation and the administrator password.
 * @returns The account's role after the change.
 */
@Remote('adminConfirmRole') async adminConfirmRole(request: MuseAdministratorConfirmRequest): Promise<MuseAdministratorChange>

/**
 * One page of image and video generations the signed-in account may see, newest first. The console decides whose.
 * @param request - Filters and the previous page's cursor.
 * @returns Rows with output references only, the next page's cursor, and the time range read.
 */
@Remote('generationJobs') async generationJobs(request: MuseGenerationRecordsRequest): Promise<MuseGenerationRecords>

/**
 * One generation job's live state, as the gateway reports it to the signed-in account.
 * @param id - The job's id.
 * @returns Its state, progress where the supplier gives one, error and output references.
 */
@Remote('generationJob') async generationJob(id: string): Promise<MuseGenerationJobView>

/**
 * Links to generation outputs, each for one file and valid at most an hour. They are for showing
 * the outputs now and are never to be kept or shown to a model.
 * @param refs - 1–120 output references.
 * @param size - `thumb` for a small image or a frame, `full` for the file.
 * @returns One item per reference, in order: a link, or the gateway's code and sentence.
 */
@Remote('generationMedia') async generationMedia(refs: readonly string[], size: MuseGenerationMediaSize): Promise<MuseGenerationMediaItem[]>

/**
 * The video models the gateway offers, with their prices, status and choices.
 * @returns The models, by id.
 */
@Remote('videoModels') async videoModels(): Promise<MuseVideoModelView[]>

/**
 * The video models as {@link videoModels} gives them, with the gateway's remark on their resolutions, for a card that shows
 * both. This Host-only method is absent from the renderer's Remote interface.
 * @returns The models, and `resolution_note` when the gateway sent one.
 */
async videoModelListing(): Promise<{ models: MuseVideoModelView[]; resolution_note?: string }>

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
async saveVideoSettings(sessionId: string, choice: MuseVideoSettingsChoice): Promise<MuseVideoSettings>

/**
 * A new estimate for a video batch that awaits confirmation, with scalar edits; nothing is saved or asked.
 * @param batchId - The awaiting batch, as `video_generate` with `quote` returned it.
 * @param edits - Model, resolution, ratio and an episode range; any other field, such as an older card's sound choice, is ignored.
 * @returns The batch as it would be.
 */
@Remote('videoEstimate') async videoEstimate(batchId: string, edits: MuseVideoEstimateEdits): Promise<MuseVideoBatchReading>

/**
 * One video batch of this Host: progress by episode, estimate and spending, and why it stopped; with an
 * episode, that episode's shots and their output references.
 * @param batchId - The batch.
 * @param episode - An episode label, for its shots.
 * @returns The batch, identifiers and references only.
 */
@Remote('videoBatch') async videoBatch(batchId: string, episode?: string): Promise<MuseVideoBatchReading>

/**
 * The video batches the given conversations confirmed, as a Bot or group page's background bubble shows them: running
 * and interrupted batches, and a batch that stopped early other than by the person until `videoBatchStoppedShownMs`
 * after it ended.
 * @param sessionIds - The page's conversations.
 * @returns At most 20 batches, newest first, and how many more match.
 */
@Remote('videoBatchActivity') async videoBatchActivity(sessionIds: readonly SessionId[]): Promise<MuseVideoBatchActivities>

/**
 * Stop a video batch for the person, as `video_batch` stop does: a running batch submits nothing new and follows its
 * in-flight shots to their end, an interrupted one follows its in-flight shots, and an awaiting one is dropped. The
 * confirming conversation is told when the batch ends.
 * @param batchId - The batch.
 * @returns Completion after the stop is saved.
 */
@Remote('videoBatchStop') async videoBatchStop(batchId: string): Promise<void>

/**
 * Submit one explicitly authored remark to the signed-in Muse account's inbox.
 * @param request - Target, category, note and optional related-excerpt choice.
 * @returns A confirmed durable inbox receipt, without a cookie or transcript.
 */
@Remote('feedback') async feedback(request: MuseFeedbackRequest): Promise<MuseFeedbackReceipt>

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
async submitAudio(file: string, id: string, sha256: string, language: 'zh' | 'auto', purpose?: MuseAsrPurpose, signal?: AbortSignal, service?: MuseAsrServiceVersion, expectedLogin?: string): Promise<MuseAsrJob>

/**
 * List the transcription services this account's gateway can run and what each costs per audio hour.
 * @param signal - Cancellation of this request.
 * @returns The services, the default service and the service each purpose routes to.
 */
async audioServices(signal?: AbortSignal): Promise<MuseAsrServiceListing>

/**
 * Query a previously submitted transcription without making another paid submission.
 * @param id - Persisted idempotency UUID.
 * @param signal - Cancellation of this status request.
 * @returns Task state and timed segments when complete.
 */
async audioStatus(id: string, signal?: AbortSignal): Promise<MuseAsrJob>

/**
 * Read the saved identity for Host tools without refreshing Desktop consumers.
 * @returns Current local account state without credentials.
 */
async readLocalStatus(): Promise<MuseAccountStatus>

/**
 * The signed-in person's money from the account gateway's ledger. A late balance for a replaced login fails with
 * `muse-credit/login-changed`. A denied read fails with `muse-credit/forbidden`. Neither is retried.
 * @returns Total, used and left in fen, the lead who adds money, spending by kind and the last week's pace.
 */
@Remote('credit') async credit(): Promise<MuseCreditMe>

/**
 * What the signed-in account spent over a range on every device, chat included, for the settings usage page.
 * @param range - Start and end in ms.
 * @returns Total and chat fen and the range the ledger counted.
 */
@Remote('creditSpent') async creditSpent(range: MuseCreditSpentRequest): Promise<MuseCreditSpent>

/**
 * Spending totals within the signed-in person's reach. Host only; failures keep their `MuseCreditError` code and sentence.
 * @param query - Grouping, whom it covers (`me`, an account, `group:<lead>`, `dept:<id>`, `all`) and an optional range in ms.
 * @param signal - Caller cancellation.
 * @returns One row per kind, model, Bot, day or account.
 */
async creditSummary(query: { readonly by: MuseCreditSummary['by']; readonly who?: MuseCreditWho; readonly from?: number; readonly to?: number }, signal?: AbortSignal): Promise<MuseCreditSummary>

/**
 * The wallets the signed-in person may move money between, with names for people. Host only.
 * @param signal - Caller cancellation.
 * @returns The ledger mode and the wallets.
 */
async creditWallets(signal?: AbortSignal): Promise<MuseCreditWallets>

/**
 * The newest transfers into or out of one wallet the signed-in person may read. Host only.
 * @param wallet - Wallet id; omission reads the person's own.
 * @param signal - Caller cancellation.
 * @param expectedLogin - Original login identifier when recovering a transfer receipt.
 * @returns Up to 50 transfers, newest first.
 */
async creditTransfers(wallet: string | undefined, signal?: AbortSignal, expectedLogin?: string): Promise<MuseCreditTransfers>

/**
 * Move money within the signed-in person's reach, booked as done through Muse. Host only and never a Remote method:
 * only Host code that has checked who asked may call it. Sent once; a lost answer is `uncertain`.
 * @param request - Request id, original login, wallets, whole fen and an optional reason.
 * @param signal - Caller cancellation.
 * @returns The legs booked and both wallets afterwards.
 */
async creditTransfer(request: MuseCreditTransferRequest, signal?: AbortSignal): Promise<MuseCreditTransferResult>

/**
 * Read the stored identity or confirm it with the gateway.
 * @param request - Whether to verify the cookie online.
 * @returns A browser-safe status without a cookie.
 */
@Remote('status') async status(request: MuseAccountStatusRequest): Promise<MuseAccountStatus>

/**
 * Read profile and assigned groups for the saved Muse login; legacy gateways also return token usage.
 * @param request - Usage period and page for legacy gateways; omission of fields selects gateway defaults.
 * @returns Validated current-account data without credentials or model content.
 */
@Remote('details') async details(request: MuseAccountDetailsRequest): Promise<MuseAccountDetails>

/**
 * Read one account-data-v1 usage page for the saved Muse login, apart from {@link details}.
 * @param request - Usage period, range and cursor; omission of fields selects gateway defaults.
 * @returns Validated relay usage without credentials or model content.
 */
@Remote('usage') async usage(request: MuseAccountDetailsRequest): Promise<MuseAccountRelayUsage>

/**
 * Read the owner's linked computers without connecting or registering this Host.
 * @returns Current-account display metadata, or a bounded error if access or the read failed.
 */
@Remote('computers') async computers(): Promise<MuseAccountComputers>

/**
 * Sign in using UI-submitted credentials; registration requires an explicit choice.
 * @param request - Username, password and registration choice.
 * @returns The confirmed account identity and actual outcome, without credentials; post-login refresh failures do not replace it.
 */
@Remote('login') async login(request: MuseAccountLoginRequest): Promise<MuseAccountLoginResult>

/**
 * End and forget the current account session.
 * @returns Signed-out status after the gateway accepts the logout.
 */
@Remote('logout') async logout(): Promise<MuseAccountStatus>

/**
 * Start browser approval for this Desktop Host.
 * @returns A browser approval URL and matching code, without its redemption secret.
 */
@Remote('startBrowserLogin') async startBrowserLogin(): Promise<MuseBrowserLoginAttempt>

/**
 * Complete an approved login and refresh account consumers.
 * @param id - Attempt owned by this Host.
 * @returns Pending or terminal browser-safe state after local session persistence.
 */
@Remote('checkBrowserLogin') async checkBrowserLogin(id: MuseBrowserLoginId): Promise<MuseBrowserLoginResult>

/**
 * Cancel an unredeemed approval and read the account after any already-running commit settles.
 * @param id - Exact attempt to cancel.
 * @returns Current local account state.
 */
@Remote('cancelBrowserLogin') async cancelBrowserLogin(id: MuseBrowserLoginId): Promise<MuseAccountStatus>
```

Types: [SessionId](core.md)

Source: [`packages/host/muse-account/src/service.ts`](../../packages/host/muse-account/src/service.ts)

<a id="ctxmusedesktopbridge--musedesktopbridge-abstract-seam"></a>

### `ctx.museDesktopBridge` — `MuseDesktopBridge` (abstract seam)

Provider factory for an account-bound desktop, using the existing Host authority.

```ts cordis-catalog
/**
 * Create a stopped tunnel. Neither account cookies nor loopback cookies appear in URLs.
 * @param options - Verified account and local Host connection settings.
 * @returns Tunnel whose owner must await stop during account changes and disposal.
 */
abstract createTunnel(options: MuseDesktopTunnelOptions): MuseDesktopTunnel
```

Source: [`packages/host/muse-account/src/desktop-bridge.ts`](../../packages/host/muse-account/src/desktop-bridge.ts)

<a id="ctxmusemarket--musemarket"></a>

### `ctx.museMarket` — `MuseMarket`

Local publication service; installing a package never registers or executes its Skill.

```ts cordis-catalog
/** Internal storage specification for co-located activation; not a Remote endpoint.
 * @returns Readonly resolved paths and bounds, without exposing archive contents.
 */
publicationStorage(): MarketLocalConfig

/** List registry Skills and retained local versions without reading or uploading resource directories.
 * @returns Candidate metadata, exact selectors for retained versions, and registry discovery completeness.
 */
@Remote('sources') async sources(): Promise<{ skills: { name: string; description: string; whenToUse?: string; sourceId?: MarketSourceId; version?: string }[] complete: boolean }>

/** Prepare one selected local Skill as a disabled publication without uploading it.
 * @param metadata - Explicit author metadata.
 * @param skillName - Exact registry invocation name or sourceId returned by sources() for a retained version.
 * @returns Verified disabled installation containing the selected complete bundle.
 */
@Remote('prepare') async prepare(metadata: MarketMetadata, skillName: string): Promise<MuseMarketInstallation>

/** Retain a publication's existing portrait or bind an unassigned portrait in a separate immutable package.
 * @param id - Exact installed release whose archive and extracted resources must verify.
 * @param presetPortrait - Safe presentation asset key assigned by the creator preview.
 * @returns Existing portrait-bearing installation or a new disabled installation; originals and defaults remain unchanged.
 */
@Remote('prepareUpload') async prepareUpload(id: MarketReleaseId, presetPortrait: string): Promise<MuseMarketInstallation>

/** Import a user-selected publication without activation or network access.
 * @param base64 - Complete, canonical base64 ZIP bytes.
 * @returns Matching installation or a newly committed disabled release.
 */
@Remote('importPackage') async importPackage(base64: string): Promise<MuseMarketInstallation>

/** List retained publication records; none is activated by this service.
 * @returns Validated disabled local installations.
 */
@Remote('installed') async installed(): Promise<MuseMarketInstallation[]>

/** Export original package bytes after verifying every extracted resource.
 * @param id - Exact installed release identity.
 * @returns Portable filename and complete canonical base64 ZIP.
 */
@Remote('exportPackage') async exportPackage(id: MarketReleaseId): Promise<{ name: string; base64: string }>

/** Remove a disabled publication record without deleting reusable archive bytes.
 * @param id - Exact installed release identity.
 */
@Remote('removePackage') async removePackage(id: MarketReleaseId): Promise<void>
```

Source: [`packages/host/muse-market/src/index.ts`](../../packages/host/muse-market/src/index.ts)

<a id="ctxmusemarketcloud--musemarketcloud"></a>

### `ctx.museMarketCloud` — `MuseMarketCloud`

Explicit cloud operations over immutable local archives; installation never activates a Skill.

```ts cordis-catalog
/** Search the bounded published catalog anonymously, or the signed-in creator's private records.
 * @param q - Search words, at most 200 characters, matched against the bounded current catalog.
 * @param mine - Whether private creator-visible publications are requested.
 * @returns At most catalogLimit validated records; oversized replies refuse instead of truncating.
 */
@Remote('catalog') async catalog(q: string, mine: boolean): Promise<MarketPublication[]>

/** Search the original public Skill catalog without reading or sending account credentials.
 * @param query - Search words, at most 200 characters; empty selects all original Skills.
 * @returns Validated original resources within the configured catalog and archive bounds.
 */
@Remote('legacyCatalog') async legacyCatalog(query: string): Promise<MarketLegacyResource[]>

/** Verify and convert an original public ZIP without activating it or changing a Session binding.
 * @param id - Original catalog identity selected by the caller.
 * @param expectedSha256 - Original archive digest observed when selecting that resource.
 * @returns Fresh catalog metadata and the disabled canonical local installation, deduplicated by its converted bytes.
 */
@Remote('installLegacy') async installLegacy(id: MarketLegacyResourceId, expectedSha256: string): Promise<{ resource: MarketLegacyResource installation: MuseMarketInstallation }>

/** Read admitted publishing teams and administrator capability for the current login.
 * Original two-field market identities obtain their account id from the same session's account endpoint.
 * @returns Validated public identity facts without the private account cookie.
 */
@Remote('identity') async identity(): Promise<MarketIdentity>

/** Read one original publication using current account visibility.
 * @param id - Exact 32-character cloud publication identity, distinct from a local SHA.
 * @returns Complete validated public or authorized private metadata.
 */
@Remote('getPublication') async getPublication(id: MarketPublicationId): Promise<MarketPublication>

/** Upload exact retained local bytes as a private draft; retry only with the original key and archive.
 * @param localId - Exact 64-character local archive SHA identity.
 * @param publisherId - Admitted publishing team selected by the caller.
 * @param requestId - Original account-scoped upload key retained across uncertain replies.
 * @returns The exact archive's cloud record; upload never submits it for review.
 */
@Remote('publishDraft') async publishDraft( localId: MarketReleaseId, publisherId: MarketPublisherId, requestId: MarketUploadRequestId, ): Promise<MarketPublication>

/** Install the archive selected by its catalog digest without choosing a default or changing Session bindings.
 * @param id - Exact cloud publication identity.
 * @param expectedSha256 - Digest the caller observed when selecting the publication.
 * @returns Original cloud metadata and the verified disabled local installation.
 */
@Remote('installPublication') async installPublication( id: MarketPublicationId, expectedSha256: string, ): Promise<{ publication: MarketPublication; installation: MuseMarketInstallation }>

/** Explicitly submit, approve, reject or withdraw the revision the caller inspected.
 * @param id - Original cloud publication identity.
 * @param revision - Positive revision the caller reviewed; never replaced after a conflict.
 * @param action - Requested transition; submit is separate from private upload.
 * @param note - Explicit review note, at most 2000 characters.
 * @returns Confirmed response or exact matching state read back after an uncertain response.
 */
@Remote('review') async review(id: MarketPublicationId, revision: number, action: MarketReviewAction, note: string): Promise<MarketPublication>
```

Source: [`packages/host/muse-market/src/cloud.ts`](../../packages/host/muse-market/src/cloud.ts)

<a id="ctxwebapp--webapp"></a>

### `ctx.webApp` — `WebApp`

The Web GUI this process serves, provided by the `web-runtime` row.

```ts cordis-catalog
/**
 * The URL this GUI advertises, also used for `DSH_WEB_URL` and the startup URL line.
 * @returns the configured `publicUrl`, otherwise the listener origin.
 */
getAdvertisedUrl(): string
```

Source: [`packages/bundle/web-app/src/index.ts`](../../packages/bundle/web-app/src/index.ts)

<a id="ctxwebserver--webserver"></a>

### `ctx.webServer` — `WebServer`

The browser HTTP carrier service. Activation loads any configured TLS material, then listens immediately; a material or listen failure rejects initialization, and the boot process reports the failed fiber. Route registration order does not affect requests because configured named routes must be distinct, and a request no named route matches is answered 404 until the fallback owner registers.

```ts cordis-catalog
/**
 * The root URL local clients use to reach the bound listener: the protocol,
 * the {@link bindUrlHost} form of the bind address, and the listening port.
 * @returns the origin, for example `http://127.0.0.1:3080`.
 * @throws before `listen` binds a port, or when the bind address has no URL form.
 */
getOrigin(): string

/**
 * Register a named route. Duplicate (kind, path) throws — route patterns are
 * a composition-level contract, so a collision is a misconfiguration.
 * @param route - kind, path, and the owning handler or resource.
 * @returns the disposer removing the route.
 */
register(route: WebRoute | WebResourceRoute): () => void

/**
 * Register an exact-path HTTP upgrade route. Duplicate paths throw because
 * one socket can have only one protocol owner.
 * @param route - pathname and handler owning negotiation plus socket use.
 * @returns the disposer removing the route.
 */
registerUpgrade(route: WebUpgradeRoute): () => void

/**
 * Claim the fallback seat: the handler or resource answering every request
 * no named route matches (the SPA dist server in the shipped Web
 * composition). One owner only — a second registration throws, because two
 * fallbacks cannot compose.
 * @param fallback - a handler owning the full response lifecycle of
 * unmatched requests, or `{ resource }` answering them.
 * @returns the disposer releasing the seat.
 */
registerFallback(fallback: WebRoute['handler'] | Pick<WebResourceRoute, 'resource'>): () => void

/**
 * Read the response an HTTP request for the same URL would receive, as the
 * resource computes it for `peer`, without an HTTP exchange. The request
 * path picks the responder by the HTTP match order — exact, longest prefix,
 * then the fallback — and only a resource answers. This method checks no
 * cookie, Host, or Origin: the caller admits the reader before reading.
 * @param request - the read; its URL path selects the responder.
 * @param peer - the Peer the read speaks for, passed to the resource.
 * @returns the resource's response, without a body for HEAD as over HTTP;
 * 405 with `Allow: GET, HEAD` for any other method, checked before matching,
 * where over HTTP a handler route or an unmatched path answers such a
 * method itself; 404 when the path matches a handler route, or reaches the
 * fallback seat while it is unclaimed or holds a handler. A resource that
 * throws rejects the read, where an HTTP request would receive 400.
 */
async readResource(request: Request, peer: PeerScope): Promise<Response>

/**
 * Register a raw-HTML index transform, the escape hatch for markup no
 * {@link IndexInjection} row expresses: {@link renderIndex} applies taps in
 * registration order after rendering the structured rows.
 * @param transform - pure html-to-html function.
 * @returns the disposer removing the transform.
 */
tapIndex(transform: (html: string) => string): () => void

/**
 * Run an index.html body through the registered taps in registration order
 * — called by the fallback owner on every index response it renders.
 * @param html - the raw index.html body.
 * @returns the transformed body.
 */
applyIndexTaps(html: string): string

/**
 * Gather the structured injection table for one Peer: one
 * `webserver/index-inject` emit, every subscriber pushes its current rows.
 * Fresh per call, so subscribers read live state (module graph, theme
 * preference, the Peer's access) at emit time.
 * @param peer - the Peer the page speaks for.
 * @returns rows in subscriber activation order.
 */
collectIndexInjections(peer: PeerScope): IndexInjection[]

/**
 * Render one index.html body for one Peer: the structured injection table
 * first, then the raw `tapIndex` transforms over the result.
 * @param html - the raw index.html body.
 * @param peer - the Peer the page speaks for.
 * @returns the transformed body.
 */
renderIndex(html: string, peer: PeerScope): string
```

Source: [`packages/host/webserver/src/index.ts`](../../packages/host/webserver/src/index.ts)

<a id="connection-events"></a>

### `connection/*` events

<a id="connectionrequest--waterfall"></a>

#### `connection/request` — waterfall

Admit or wrap an authenticated shared API request, including body transfer. Existing requests continue when a listener refuses subsequent requests.

```ts cordis-catalog
/**
 * Admit or wrap an authenticated shared API request, including body transfer.
 * Existing requests continue when a listener refuses subsequent requests.
 * @param request - Authenticated incoming HTTP request.
 * @param response - Response owned until the delegated bridge settles.
 * @param next - Delegate to the next listener or the shared API bridge.
 * @mode waterfall
 */
'connection/request'(request: IncomingMessage, response: ServerResponse, next: () => Promise<void>): Promise<void>
```

Source: [`packages/client/connection/src/index.ts`](../../packages/client/connection/src/index.ts)

<a id="connectionupdate-pause--serial"></a>

#### `connection/update-pause` — serial

Stop accepting and drain client streams for an approved Desktop update.

```ts cordis-catalog
/**
 * Stop accepting and drain client streams for an approved Desktop update.
 * @mode serial
 */
'connection/update-pause'(): Promise<void>
```

Source: [`packages/client/connection/src/index.ts`](../../packages/client/connection/src/index.ts)

<a id="connectionupdate-resume--serial"></a>

#### `connection/update-resume` — serial

Resume client streams after a cancelled or failed Desktop update.

```ts cordis-catalog
/**
 * Resume client streams after a cancelled or failed Desktop update.
 * @mode serial
 */
'connection/update-resume'(): void
```

Source: [`packages/client/connection/src/index.ts`](../../packages/client/connection/src/index.ts)

<a id="muse-account-events"></a>

### `muse-account/*` events

<a id="muse-accountdesktop-refused--emit"></a>

#### `muse-account/desktop-refused` — emit

The account relay refused this Host's desktop connection; the account service then confirms the saved login once.

```ts cordis-catalog
/** The account relay refused this Host's desktop connection; the account service then confirms the saved login once.
 * @mode emit
 */
'muse-account/desktop-refused'(): void
```

Source: [`packages/host/muse-account/src/types.ts`](../../packages/host/muse-account/src/types.ts)

<a id="muse-accountsession-changed--emit"></a>

#### `muse-account/session-changed` — emit

Local account identity changed; consumers discard private authority and reverify.

```ts cordis-catalog
/** Local account identity changed; consumers discard private authority and reverify.
 * @mode emit
 */
'muse-account/session-changed'(): void
```

Source: [`packages/host/muse-account/src/types.ts`](../../packages/host/muse-account/src/types.ts)

<a id="webserver-events"></a>

### `webserver/*` events

<a id="webserverindex-inject--emit"></a>

#### `webserver/index-inject` — emit

Collect the structured index injection table for the page `peer` speaks for. Emitted on every index render and every worker boot-payload request; listeners push their current rows, so a row's data is read fresh at emit time.

```ts cordis-catalog
/**
 * Collect the structured index injection table for the page `peer` speaks
 * for. Emitted on every index render and every worker boot-payload
 * request; listeners push their current rows, so a row's data is read
 * fresh at emit time.
 * @param table - Mutable row table; listeners append in activation order.
 * @param peer - The Peer the rendered page speaks for.
 * @mode emit
 */
'webserver/index-inject'(table: IndexInjection[], peer: PeerScope): void
```

Source: [`packages/host/webserver/src/index.ts`](../../packages/host/webserver/src/index.ts)
<!-- END GENERATED cordis-surface -->
