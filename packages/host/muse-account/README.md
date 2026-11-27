---
description: "Sign in to MUSE for account-authorized models, web search, cloud speech and Desktop services."
kind: "package-reference"
---

# @deepseek-ai/dsh-muse-account

English | [中文](README.zh.md)

## Summary

Sign in to MUSE from Desktop Settings without entering a password in a model conversation. Use the account model catalog, optional web search, cloud transcription, feedback, data-station Douyin downloads and desktop remote access through the configured Muse gateway. Account credentials remain in Host storage.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Muse Desktop offers MUSE sign-in before model setup on a blank first run; **Sign in later** leaves the account available from the sidebar and **Settings → MUSE Account**. Opening the page refreshes the model catalog; use **Verify status** to ask the gateway to confirm the account identity. The account page starts Feishu browser sign-in without username, password or registration fields. The same session loads the website model catalog and authorizes model requests and speech transcription. A fresh profile selects the first Muse model automatically; an old direct default without its own configured credential selects the corresponding Muse route. Models settings still accepts custom providers and credentials, and configured custom defaults remain selected. Signing out removes only Muse routes. The official DeepSeek route and GLM-5.3 models explicitly supply their thinking protocol and required `reasoning_content` field in both transports; model history never depends on guessing the upstream vendor from the proxy URL. Official Zhipu GLM-5.3 requests retain historical thinking with `clear_thinking: false` when thinking is enabled and send `tool_stream: true` when tools are present, so tool arguments can arrive incrementally.

After each successful catalog refresh and while an Agent is being created, Muse can replace an unconfigured direct selection with the same model on its Muse route. The complete provider, model, and explicit reasoning choice must still match the observed selection; a changed account, configured personal credential, unavailable model or explicit reasoning effort, or newer choice prevents that replacement. The repair records only a future-step model selection. An already assembled request keeps its captured route, including its normal credential failure; refresh the catalog or choose a Muse model explicitly before retrying.

With a gateway that exposes personal details, the account page displays the current profile, assigned Muse groups, and Feishu department paths synchronized during an authorized sign-in. Missing directory permission and unavailable synchronization remain explicit. Token usage supports today, seven days, thirty days, or all recorded history, with model and daily summaries and paginated request details. Input includes cached input; cached and reasoning counts are also displayed separately. Unknown provider counters remain unknown rather than becoming zero in request details.

The Host first probes the personal `/api/muse/identity` capability. A valid version-one identity selects account-data-v1 without requesting another protocol's details endpoint. An unrecognized probe selects the full personal-details API; its service failures remain failures. A claimed version-one identity with invalid fields is rejected, and authentication or rate-limit responses never select another protocol. The optional `/api/muse/profile` supplies personal details, administrator-assigned Muse groups and account-level Feishu department paths, with the Feishu job title and direct manager's name when the gateway's organization sync provides them; its account ID and username must match the authenticated identity. A profile HTTP 404 leaves personal details and Muse groups unavailable; absence does not establish an empty membership. The Host reads `/api/workbench?scope=self&from=…&to=…`, validates its single member, and discards task and production content. Its department paths supply organization data when no profile exists; profile organization takes precedence. A workbench HTTP 404 leaves that capability unavailable; valid empty paths mean no assigned department. Account changes during a read reject the previous account's result.

Account-level organization aggregates exceeding 100 departments are marked unavailable as a whole, without displaying a truncated list or blocking profile, Muse group and usage reads. The complete response remains bounded to 4 MiB.

The workbench's recorded server-relay history is a separate cumulative summary, independent of the selected request-ledger period. It covers available logs from the later Beijing calendar day of account creation and recording start; it is not a complete supplier bill since registration. An initial thirty-day query is reused, and older history uses consecutive, nonoverlapping windows of at most thirty days with a fixed final date. One `requestTimeoutMs` deadline bounds the whole read; changed recording metadata, invalid ranges and incomplete later windows are rejected. Missing metering metadata or unavailable metering omits history without discarding valid departments. Nullable counters remain unknown, integer overflow never produces rounded totals, limited coverage remains explicit, and write failures mark degraded health. History and the separate request ledger overlap and must never be added together.

The request ledger covers gateway relay requests, uses inclusive UTC date ranges, and retains nullable supplier counters and ledger health. Its full-range summary stays separate from cursor-paginated request records; following a cursor retains the successful response's dates across UTC midnight. Today, seven days and thirty days are supported for this ledger; all-history paging rejects with `muse-account/unsupported-period`.

Browser sign-in opens only the configured Muse origin at its exact Desktop approval or Feishu entry URL; extra query parameters and fragments are rejected. The Host requests `provider=feishu`; a Feishu-enabled gateway redirects directly to Feishu's official authorization UI, then the user compares the Desktop code and confirms the device on a MUSE page. Gateways without Feishu support keep the original approval URL, and new gateways retain that URL for older clients that omit the provider field. The short-lived approval exchanges for a separate Desktop session. The redemption secret stays in Host memory and never reaches the UI, browser URL, agent or Session log. The Host verifies identity and writes the existing origin-bound session file before reporting success. Start, check and cancellation serialize with each other; manual login and logout first collect cancellation. A committed login uses the same model, speech and remote-desktop consumers as password login. Gateway restart or lost redemption requires a new attempt. Deploy the matching account-gateway endpoints before using the browser button; legacy authentication interfaces remain available to existing consumers.

Once authentication saves the account session, Desktop reports sign-in success even if the immediate desktop-connection or model-catalog refresh fails. Reading account status likewise treats the controller's local or explicitly verified result as authoritative; refresh failures are logged independently and scheduled catalog polling can retry them. A 401 from the provider catalog withdraws Muse routes without deleting the account session. Explicit account verification owns rejection of an invalid saved session.

Supplier credentials never reach Desktop. Every Muse model request goes to the account gateway relay with the signed-in session, and the gateway calls the supplier with keys that stay on the server. The catalog request negotiates no other transport, and any supplier address or credential field in a catalog response is discarded unread. Each catalog refresh, including the one at startup and while signed out, first deletes any `model-access.json` that older Desktop versions saved beside `session.json`; a filesystem failure other than absence fails that refresh. Keys those versions downloaded remain valid at the supplier until they are rotated there.

Model refusals and cancelled streams expose fixed diagnostics with their error category, HTTP status and retry delay when available. For supplier failures, the Host diagnostic log records only provider, model, category, HTTP status, and a bounded supplier request ID; supplier error text, credentials, authorization headers, diagnostic request IDs and chained exceptions do not enter Session logs. A failure outside the fixed categories becomes `UNKNOWN`, and the Host log records a warning with its provider, model, source, error class and upper-snake code. For a thrown value, the warning adds the first line of its message, cut before the first quotation mark, with opaque runs of 24 or more token characters removed and at most 160 characters, so reply text and tool arguments stay out. Successful model content and replay metadata remain intact. A reply whose tool arguments are not valid JSON keeps `INVALID_TOOL_ARGUMENTS`; no tool from that reply ran, so the route's retry policy can send the request again. Content-safety refusals retain `CONTENT_FILTER` and never become a transient retry category.

After bounded retries on the selected Muse account route, classified quota, rate limit, server, timeout, connection, and empty-response failures try other authorized, selectable suppliers in the same turn, choosing at most one model per supplier. The same model takes priority, then a model in the same family. A candidate must support images anywhere in the current history, the original model's context capacity, an explicit output limit, and an explicit reasoning effort. Each switch records the normal model selection and assembles the next step's prompt and tools again; tool calls from failed streams never execute. Exhausting candidates stops with an error. Logout, user cancellation, account or supplier authentication failure, content safety refusal, invalid requests, uncertain admission, and request deadlines never switch routes; personal providers are never selected automatically.

The opt-in DeepSeek V4.1 Flash relay receives a SHA-256 Session key in `x-muse-model-session` only at the configured Muse origin. The gateway chooses between Jubian and Bailian for that model. The unified Flash, `jubian-pro`, and `jubian-tested` routes retain their selected model when the gateway cannot complete a request.

Each Muse model call receives a random `client_request_id`. Host diagnostics correlate its Session, provider, model and purpose with bounded response identifiers, completion reason and usage when available. Diagnostic token counts accept only nonnegative safe integers; invalid fields are omitted without changing model stream chunks. The adapter passes the public request-header preparation waterfall; only requests to the configured Muse relay origin carry `x-muse-client-request-id`. Diagnostic records exclude message bodies, credentials, complete headers and exception text; these request identifiers do not add Session events or change replay metadata. A client request identifier names one prepared call; gateway HTTP attempts have separate identifiers.

Models use each account model's declared default thinking level until the user explicitly selects another offered level. The prepared model carries that default into the logged request; models without thinking support receive no default effort. Yunying's exact `gpt-6.1-sol` model uses `max_completion_tokens` for its output limit.

On the `volcengine-ark` account route, DeepSeek V4.1 Flash `260910` and `261017` IDs with either `v4-1` or `v4.1` use `thinking.type`. The `alibaba-bailian` route's exact `deepseek-v4.1-flash-1017` ID uses `enable_thinking`. Both preserve assistant `reasoning_content` through tool continuations and honor the catalog's default effort or an explicit `off` choice. The account catalog declares each model's supported efforts.

Model menus expose only the effort levels advertised by the account catalog. Yunying GPT-6.1 Sol supports `low`, `medium`, `high`, `xhigh`, and `max`; Gemini 3.1 Pro supports `low`, `medium`, and `high`. The Session menu retains its personal-default save behavior without changing the server catalog defaults. Gemini keeps `include_thoughts: true` alongside the selected `reasoning_effort`. A requested level does not guarantee that the supplier returns a visible summary on every step.

A model choice saved during catalog refresh takes precedence over initial account default selection. The refreshed catalog remains available; an unrelated settings write failure still rejects the refresh.

An existing conversation with an unconfigured direct route can use the same exact model advertised by Muse. The Host records that change through normal model selection and request headers only while the assembled provider, model and reasoning choice still match the current selection; a newer user choice remains selected. If Muse does not advertise that model, the conversation asks the user to choose an available Muse model from the picker.

The message rating and task feedback dialogs submit to the Muse opinion inbox through the [account UI](../../client/ui-muse-account/README.md). A submission uses the saved Desktop account and retains its category and local Session/message identifiers. The optional related-excerpt checkbox starts clear; selected diagnostics contain only bounded visible request and answer text, with known credentials removed. No tool arguments, tool results, reasoning, attachments, or full Session log are sent. A confirmed inbox receipt closes the form; login, network, and account-switch failures retain the draft. An uncertain result requires checking the inbox before another submission. Administrators review all submitted opinions at `/feedback`; ordinary users see their own.

With `feedbackTools: true`, `muse_feedback_submit` submits an explicit user problem or suggestion from the calling Agent’s Session, and `muse_feedback_status` reads a receipt owned by the signed-in account. Submission requires a stable `requestId`, title, category and text; related visible excerpts remain opt-in. Retain the original key and identical content after an uncertain result. A matching legacy-server receipt is still confirmed, but reports unavailable duplicate protection and must not be resubmitted. Changing captured excerpts or feedback text under an existing key is rejected as a conflict. Status replies omit transcript, attachments and history, and remove known credentials. A saved submission is distinct from a fix or a released version.

`muse_feedback_download` saves one existing inbox attachment on request. Provide the feedback receipt ID and attachment index (0–2). The inbox applies its existing read permissions. The tool saves up to 2 MiB under a generated filename in the calling Session’s current local working directory if workspace policy permits it. It preserves existing files and returns the path relative to that directory, the byte count, and the media type. Treat downloaded attachments as untrusted evidence.

### Account-authorized web search

With `webSearch: true`, Muse Desktop selects the `muse` search provider while retaining the existing `http` provider for `web_fetch`. The existing `web_search` tool sends each query and optional result count to the same-origin `/api/web/search` endpoint using the saved Muse session. Official search API keys remain on the server; local `DEEPSEEK_API_KEY`, model credentials and DeepSeek Account sign-in are not required. Non-Muse profiles retain their configured search providers.

Search refuses redirects, observes its own `searchRequestTimeoutMs` deadline, caps gateway JSON at 1 MiB, and returns only validated source URLs, titles, snippets or summary fallbacks, and dates. The tool's source limit remains in force. Signing out or switching accounts during a request rejects its result. Errors use fixed diagnostics without raw gateway bodies, credential values or transport exceptions; there is no automatic retry. Unloading the plugin cancels and awaits active searches. The account gateway must deploy this endpoint before a client selects the provider.

### Company media

With `mediaTools: true`, four deferred tools use the current private Muse login: `muse_media_data`, `muse_media_download`, `muse_media_task`, and `muse_media_import`. `muse_media_download` saves TikTok and Bilibili works only; a Douyin platform or any Douyin host in its URL or share text fails with `douyin-unsupported` before the login is read, and the result directs the model to `douyin_download`. Desktop enables them without asking employees for an upstream API key. The matching [company media gateway](../../../services/muse-media/gateway/README.md) checks company membership, task ownership and per-account limits. Permission rejection does not delete the Muse login. Every call captures the current login revision and rejects delivery after an account change; unload aborts and settles requests and local helpers.

Cloud submission requires a stable `requestId`; uncertainty requires querying the original job, never a new submission key. `cloud_saved` describes complete cloud storage only. `partial` exposes only individually accepted files and remains partial after importing one of them. Import uses the exact filename from the cloud manifest, including accepted spaces and parentheses, without renaming it. Manifest and import validation share the same filename policy: an ASCII letter or digit first, at most 128 characters from letters, digits, dot, underscore, hyphen, space and parentheses, with no `..` or path separators. The importer requires an initiating local workspace, rejects read-only policy and existing-file replacement, and uses the configured OS sandbox for workspace-write helpers. Complete byte counts, SHA-256, FFprobe metadata and full FFmpeg decoding must pass before publication. Metadata and decoding run through the configured managed subprocess service with the same workspace policy and bounded output. The receiver waits for those facts on its private control pipe before accepting a commit. `local_ready` identifies one verified image or video, with its source job state and file coverage; images do not establish video success. Use the existing `present` tool with the returned path for file cards and video inventory. The private helper is bundled inline, has no public executable, and receives no account credential.

<a id="paid-generation"></a>
### Paid generation

With `generationTools: true`, seven deferred tools use the current private Muse login against the gateway's `/api/muse/gen/*` routes: the paid `image_generate`, `video_upscale`, `subtitle_erase`, `video_generate` and `video_batch`; `video_settings` for each Bot's video parameters; and `generation_job`, which reads jobs and saves their results. The setting requires the `subprocess` and `sandboxPolicy` providers. Supplier and storage credentials stay on the gateway, which charges each job to the signed-in person and refuses it with `quota-exhausted` when that person's quota is used up. A supplier outage is reported as `upstream-unavailable`, not as the person's quota. Desktop enables them.

An image, upscale or subtitle-erase call first uploads any named working-folder files through a gateway-signed storage URL, then asks the gateway's price for every item, then passes the whole call's price once to the Host's `museSpend` rule (DS Bot): below the owner's limit it proceeds unasked, from the limit up or with an unknown price it asks on the owner's money card. The five paid tools are registered with `approval.allowMoneyAsks` so the card appears under every permission mode. Without `museSpend`, every paid call asks through ordinary approval. Each item is then submitted under `<request_id>-<n>` (a single item keeps `request_id`, which is 1–60 letters, digits, `-` or `_`) with a `carded` flag the gateway records for the daily unasked-spend reminder. A transport failure, timeout, unnamed 5xx or malformed reply after a submission was sent is `uncertain`, never a failure; a refusal the gateway names, such as `gateway_restarting`, means it was not accepted. The tool tells the model to repeat the call with the same key and arguments, which the gateway answers with the original receipt; identical working-folder files are uploaded once per Host run and their references reused, so the repeated body matches. After `request-conflict` the model is told to find the earlier job with `generation_job list` instead of submitting under a new key. Working-folder files are read only when their real path, after links, is inside the working folder; `video_upscale` and `subtitle_erase` take no model. Results are output references; signed upload and download URLs never enter a tool result, the log or the model. `generation_job` reads one job or pages one person's jobs with scalar filters.

Models stay the agent's choice. Without `model`, `image_generate` sends `generationImageModel` (`muse-image`), the gateway's logical model that starts from the channel that last worked; a named image model is used exactly, and when its supplier fails the result carries the gateway's sentence and its `hint` back to the logical model. Video has no logical model and never switches models; [video batches](#video-batches) describe how the person chooses. Each submitted image, upscale or erase item carries its quote (`yuan`, `basis`, the model tried first); `generation_job` get reports the model that actually made the result, earlier channel attempts and the actual cost, and `models` lists each operation's models, prices and last known status.

`generation_job` with `action: save` downloads every output of a `done` job into `<dir>/<job_id>/<n>.<ext>` inside the initiating Session's working folder, with `:` in the job ID written as `_`. `dir` defaults to `generationDirectory` and must resolve inside the working folder, including through symbolic links. Another job state fails with `not-ready`, and a read-only Session file policy fails with `read-only` before any gateway request. The Host signs links through `/api/muse/gen/media`, then streams each output without the Muse cookie or redirects, within `generationMaxDownloadBytes` and `generationDownloadTimeoutMs`; the extension follows the signed MIME type, otherwise the output type. Each output is written to a temporary file in the same folder and hard-linked to its name only when complete, so an existing file is never replaced and that item fails with `exists`. Signing refusals (`gone`, `forbidden`, `not-found`) and download failures are reported per item, and the call fails only when nothing was saved. Results list paths relative to the working folder for the existing `present` tool and never contain links. Unload aborts active saves and removes their temporary files.

`audio_from` names a video in the working folder whose sound goes back into a job with exactly one video output, such as a `video_upscale` result, which has no sound. FFprobe (`mediaFfprobePath`) first checks the source for an audio stream; FFmpeg (`mediaFfmpegPath`) then maps the downloaded picture and the source's first audio stream with `-shortest`, copying the audio and encoding AAC only when copying fails. Both run through the managed subprocess service, confined by the Session's file policy, within `mediaVerifyTimeoutMs`, `mediaCommandGraceMs` and `mediaCommandMaxOutputBytes`; under `workspace-write` without a sandbox provider the call fails with `sandbox-unavailable`. A source without sound keeps the video silent and reports `audio: source-has-no-audio`; when both mux attempts fail, the silent video is saved with `audio: failed`.

<a id="video-batches"></a>
### Video batches

Video parameters start empty for each Bot. `video_settings` get returns the Bot's saved settings, or null, with the gateway's video models and each model's price, status, resolutions, ratios, lengths and sound. set saves a model, which is required, with `resolution`, `ratio`, `seconds` and `audio`; `seconds` is `script` (each shot's length from its shot script, the default) or a fixed number. Fields left out keep their saved value, and the result is checked against the chosen model's lists. Settings live on the Bot record through DS Bot's `museBotSettings` service. A conversation no Bot speaks in, or a Host without DS Bot, is refused with `not-a-bot`; parameters can still be passed on each call.

`video_generate` takes `episodes`, each with labelled shots: prompt, result refs, working-folder images, a first frame and `duration_sec`. One batch holds at most `videoBatchMaxEpisodes` episodes and `videoBatchMaxShots` shots; one clip is one episode with one shot. The Bot's saved settings apply, and `model`, `resolution`, `ratio` and `audio` override them for that batch only. Without a saved or named model, nothing is priced and the result is `needs-settings` with the models, so the agent asks the person. A shot without its own length takes the saved fixed seconds; under `script` the call is refused, naming the shot. The plan is priced with the gateway's free `/api/muse/gen/video/estimate`, grouped per episode by length, in requests of at most 200 entries; an unknown price leaves that episode and the total unpriced. `quote: true` saves the plan as an `awaiting` batch and returns its view without asking, uploading or submitting. `batch_id` starts an awaiting batch, with optional `model`, `resolution`, `ratio`, `audio`, `from_episode` and `to_episode`; a started batch cannot start again. `batch_key` derives the batch ID from the conversation and the key, so a repeated call names the same batch.

Every start asks once on the money card through `museSpend.ask`, whatever the price, a free batch included. The card lists the project, episode range, shot count, total length, parameters, estimate and up to 30 episode lines. `ask` is refused at once where nobody can answer, as DS Bot's spending rule is; without DS Bot, ordinary approval asks. A refusal returns `not-confirmed` and saves nothing. A confirmed batch returns `started` with its view at once and runs in the background.

The runner first uploads the batch's working-folder images from the confirming conversation's working folder through the shared upload cache. It then submits shots in plan order under `<batch_id>-<seq>` with `carded: true`, keeps at most `videoBatchConcurrency` shots in flight, and reads in-flight jobs every `videoBatchPollMs`. A failed, canceled or uncertain job, a refused or uncertain submission, a failed upload, or spending plus the estimate of in-flight shots passing the estimate by more than `videoBatchOverrun` stops all further submissions; shots already submitted are followed to their end and finished shots are kept. A rate-limited submission waits and sends the same key again. Each request is written to the batch file with its key and `carded` before it is sent, and the file is written again as soon as the receipt or an uncertain answer arrives. A shot that is uncertain without a job ID, including one whose request was written but unanswered when the Host stopped, is read back when a confirmed start or resume runs the batch, never when the person stops it: the written request is sent again unchanged under its original key, the gateway answers an accepted one with its original receipt, and the shot is then followed like any other; a conflict or any other refusal leaves it uncertain. If the gateway never received the first request, the read-back is that shot's one submission, so the resume confirmation names these shots and their earlier estimate. When nothing is in flight the batch is `done` or `stopped`, and one notice with the source `muse-video-batch`, which counts uncertain shots as possibly charged, is injected into the confirming conversation's next step; it is logged like other injected context and does not start a turn.

`video_batch` get returns the read model, with each shot's job ID, result refs and cost for one `episode`; every uncertain shot carries `possibly_charged: true`, `totals.possibly_charged` counts them, and the result's guidance says they may already have been charged and are read back, not resubmitted. list returns this Host's 20 newest batches, awaiting ones included. stop ends submitting, drops an awaiting batch, or follows an interrupted batch's in-flight shots and reads back its uncertain ones without submitting other shots. resume asks once more, then submits shots never submitted under their original keys and failed shots under `-r<n>`; uncertain shots are only read back, never under another key, and the confirmation lists them with what they cost if the first request never arrived; `model`, `resolution`, `ratio` and `audio` change the remaining shots. Views carry IDs and refs only, never links. The exported `MuseVideoBatches` offers `view`, `estimate` and `models` for cards.

Each batch is written to `<accountHome>/generation/batches/<batch_id>.json` with atomic writes: at once before and after each submission, and within one second of other changes such as job progress. A batch found running when the Host starts, or running when the plugin unloads, becomes `interrupted` and can be resumed.

<a id="data-station-douyin-downloads"></a>
### Data-station Douyin downloads

With `douyinDownloadTool: true`, the deferred `douyin_download` tool is the only Douyin video downloader. It sends the current Muse session token in `X-Muse-Account-Token` to the data station at `douyinStationPath` on the `baseUrl` origin; the public `/data/` proxy clears `Authorization`, and the station refuses requests carrying `Origin`. Requests carry no cookie, `Origin` or requester name, refuse redirects, bound the complete JSON reply with `douyinMaxReplyBytes`, and reject a reply that echoes the token. The station checks the token with the Muse gateway, admits only its team list, and records the verified member as the requester.

With `dataStation: true`, the `museAccount` remote methods `dataBoards`, `dataPeriod`, `dataStock`, `dataRush` and `dataCollector` serve the drawer's 数据 tab: data-station rankings, the 储备看板, 立即转写 and the 绿泡泡 collector state, `dataWork` reads one work's record for the 剧本 tab's source-work card, and `dataWorks` searches the station's whole collection (全收录) for the 数据 tab and the `data_station_search` tool, read at `dataStationPath` on the `baseUrl` origin with the same account token, no cookie and no `Origin`. The station runs each request as the member the token names, so 立即转写 records that member. The board's counts include the scripts published since Beijing midnight when the station reports them; a Bot's live transcription card reads the same board. Replies are bounded by `dataMaxReplyBytes` and validated, a reply that echoes the token is refused, and failures surface as fixed `muse-data/<code>` remote errors. The same setting registers the deferred `data_station_search` tool: it searches the whole collection by title, author, ID, description and tags on one platform or all, `dataSearchPageSize` works per page, newest observation first, and reports each work's station ID, episodes or words, platform metrics, last ranking and the first 300 characters of its description; failures come back as fixed codes with guidance.

With `adminConsole`, the `museAccount` remote methods `adminSystems`, `adminPeople`, `adminSpend` and `adminRecords` read company services, accounts, estimated spend and model-request metadata from the company console at `adminConsolePath`. They send the current Muse session token in `X-Muse-Account-Token`; the account gateway decides whether that account is an administrator, and any other account receives `muse-admin/administrator-required`. The methods change nothing and return no prompts, results or credentials.

With `administrators`, the `museAccount` remote methods `adminAdministrators`, `adminPrepareRole` and `adminConfirmRole` list the enabled full administrators and grant or remove full administration through the account gateway at `/api/muse/administrators`. They send the current Muse session token as a Bearer credential. A change takes two calls: `adminPrepareRole` names the account, its new role and the role the page showed, and returns a one-time confirmation valid for two minutes with the account name, creation time and Feishu departments; `adminConfirmRole` sends that confirmation with the gateway administrator password, which the Host neither logs nor stores. Any confirmation attempt spends it. The gateway refuses a change to the caller's own role, to the configured owner account, one that leaves no enabled administrator, a grant to an account without the company Feishu sign-in, and any change while the owner account or the administrator password is not configured. Calls from another person's Peer receive `muse-admin/administrator-required`; gateway refusals arrive as fixed `muse-admin/*` codes.

With `generationRecords`, the `museAccount` remote method `generationJobs` reads one page of the signed-in account's image and video generation records from the company console at `adminConsolePath` + `/generations`, with the token in `X-Muse-Account-Token`; it passes the filters `state`, `kind`, `from`, `to`, `cursor`, `q`, `who`, `project` and `limit` through, and the console decides whose records the account sees. With `generationTools`, `generationJob` reads one job's live state and `generationMedia` asks for links to 1–120 outputs (`size` `thumb` or `full`), each valid for one file and at most an hour, both through the same gateway client as the tools. Rows carry output references, never links; a link exists only in a `generationMedia` answer and is never kept. Calls from another person's Peer receive `muse-gen/forbidden`, a read the product does not offer `muse-gen/not-offered`; other failures arrive as fixed `muse-gen/*` codes, with the server's own short sentence as `reason` when it gave one. With `generationTools`, `videoModels` lists the gateway's video models with prices, status and choices, `videoEstimate` prices a video batch that awaits confirmation again with scalar edits (model, resolution, ratio, sound, an episode range) without saving or asking, and `videoBatch` reads one batch by episode (with one episode, its shots and output references); all three read the same video batches as the tools, and their failures are `muse-gen/*` codes too.

`action: download` queues one work from a URL, share text or `aweme_id`, or every episode of one series from `mix_id` or a `douyin.com/collection/<id>` link. A `v.douyin.com` share link is resolved by one redirect read within `douyinLinkTimeoutMs`, without its body or any account credential. `action: query` reads existing records without submitting, and `action: quota` reports availability and the daily allowance that the station shares between its web page and Muse. `wait_seconds` from 0 to `douyinMaxWaitSeconds` polls records every `douyinPollIntervalMs` until every work is `done` or `failed`; cancellation ends the wait. A query requests at most `douyinListLimit` records. Results list each work's state and, when done, its public storage address; a private-mode record reads its signed address and `expiresAt`. These addresses are not local files. The station does not download a queued or saved work again, and resubmitting a failed work queues it again. Fixed codes report sign-in, team list, daily allowance, station availability, account change, unconfirmed submission, timeout and cancellation without station response text. Every request rechecks the login revision captured when the call started.

### Shared voice registration

`MuseAccountService.requestVoiceSlot` is Host-only and uses the current private Muse session to call the [shared registration coordinator](../../../services/muse-accounts/README.md#shared-voice-registration). It sends the Jubian token only as a private transport header, verifies the account revision after the response, refuses redirects, bounds strict UTF-8 coordination responses to 16 KiB and performs no retries. It is not a Remote method or model-visible credential accessor. Unconfigured servers refuse new coordinated registration; existing audio reuse and non-audio work remain available.

<a id="host-credential-reads"></a>
### Host credential reads

`MuseAccountService.loginIdentity()` gives Host-side consumers that keep state per login a private local identifier: a hash of the gateway origin, saved cookie and session revision that changes whenever the saved session is replaced. It makes no network request, is not a Remote method, and refuses when no session is saved. The [Router](../../session/session-coordinator/README.md) keys the signed-in account's retained conversation with it.

The package's main export `readMuseSession(file, baseUrl)` reads the explicitly selected private session file for one configured canonical gateway origin. An absent file or a session for another origin returns null; malformed stored data refuses. Host integrations can reuse this reader without mounting the account's model providers. The returned cookie is private Host data and must never enter Remote results, model messages or another origin's requests. [`muse-market/cloud`](../muse-market/README.md#account-bound-cloud) uses this reader with its independent `sessionFile` setting.

With `maskSignInToken`, the Host replaces the stored sign-in token and stored keys with `[redacted secret]` in every tool result before the result is logged, shown or sent to a model. Stored keys are the values of API-key credential records, model provider keys, environment values whose name marks a token, secret, password, key or cookie, and the references named in `maskCredentialRefs`; only values of 16 or more characters are masked, and the list is read again after any credential changes. It masks the token alone and inside a `__Host-muse=` cookie, any other Muse gateway cookie value of 16 or more characters, and tokens this Host stored earlier in the same run, reading the session file after each call. Masking happens twice. A `tools/execute` wrapper masks the canonical value, a failure's text and message, and attached contexts before any `tools/post-execute` listener runs; the tool renders the masked value itself, so output limits, spill files, programmatic callers, content and presentation metadata only see masked text. A `tools/post-execute` listener mounted with `prepend` then masks, in place, whatever other listeners put in the result, keeping their replacement. Output that reaches an agent outside a tool result is not masked: Muse presets set the background-job plugin's `inlineOutputBytes` to 0, so a finished job's output is read only through `job_output`. The read itself is not stopped: see [Known Limitations](#known-limitations-and-deferred-work).

Successful local sign-in, sign-out and browser-login completion emit ordinary `muse-account/session-changed`; changed observed account status also emits it. The notification carries no credential or identity payload. Consumers revoke cached private capabilities and query the actual current identity again; external session-file replacements are verified by the account-bound transport on each request.

### Cloud transcription

Cloud transcription responses retain only validated provider quota categories and an optional `recovery.retry_after` delay in seconds. A lifetime quota requires restoring the original application's allowance before querying its existing task; neither this metadata nor an HTTP 429 authorizes a new paid submission. The Host caps ASR error bodies at 4 MiB before classifying their JSON. An HTTP 404 permits original-job recovery only when the Muse gateway confirms that the job is missing. Proxy or storage failures leave submission unconfirmed and retain the original receipt.

After the native importer finishes verification and publication, the account transport sends one bounded, owner-scoped import confirmation using the exact file lease and digest. Ordinary reads, failed decodes and incomplete transfers do not confirm imports. A failed or lost confirmation is not retried and leaves the longer cloud retention period; it does not invalidate an otherwise verified local file. Old servers without a lease remain usable. Account changes and cancellation before local commit still refuse delivery; confirmation cannot roll back an already committed local file.

### Minimal configuration

The Desktop Host mounts this row from [`desktop.cordis.patch.yml`](../../../apps/desktop-host/config/desktop.cordis.patch.yml):

```yaml
- name: '@deepseek-ai/dsh-muse-account'
  config:
    baseUrl: https://muse.aigc-pipeline.cn
```

| Field | Default | Meaning |
|---|---|---|
| `baseUrl` | Required | HTTPS gateway origin; loopback HTTP is allowed for a local gateway. |
| `excludedModelPrefixes` | `[]` | Case-insensitive model-name prefixes omitted from account-supplied models; an optional provider path is stripped before comparison. Custom providers are unaffected. |
| `excludedModels` | `[]` | Exact `{ providerId, modelId }` pairs omitted from the account catalog. Other providers with the same model ID and personal adapters are unaffected. |
| `excludedProviderIds` | `[]` | Exact account provider IDs omitted from the catalog. IDs follow the gateway's lowercase identifier syntax; personal adapters are unaffected. |
| `hiddenProviderIds` | `[]` | Exact account provider IDs kept registered and resolvable, but omitted from model pickers and from newly chosen account defaults, except for `visibleModels`. A saved default, Session, or Bot that names a model on a hidden provider keeps that model and its route; clients list only model ids, and every account route is registered under the neutral display name `Muse`. IDs follow the gateway's lowercase identifier syntax; personal adapters are unaffected. |
| `visibleModels` | `[]` | Exact `{ providerId, modelId }` pairs selectable within hidden account providers. Excluded providers and models remain excluded; other providers and personal adapters are unaffected. |
| `modelRefreshMs` | 60,000 | Model catalog refresh interval in milliseconds, from 10,000 to 3,600,000. |
| `accountHome` | Active DSH home | Absolute directory containing this product's account session file. |
| `accountPinFile` | Unset | Optional absolute path of a file holding the only account id (16 lowercase hex characters) this host accepts. Password and Feishu sign-in are refused with `account-not-allowed` for any other account; before the desktop connection starts, the gateway confirms the saved login's account and a login of another account is removed. A missing or malformed file refuses all. The file is read on each sign-in and connection. |
| `requestTimeoutMs` | 15,000 | Account gateway request timeout in milliseconds, from 1,000 to 120,000. |
| `webSearch` | `false` | Register the `muse` search provider when the web service is present; Muse Desktop enables it. |
| `searchRequestTimeoutMs` | 60,000 | Independent account-authorized search timeout in milliseconds, from 1,000 to 120,000. |
| `modelRequestImageMaxBytes` | Adapter default (`20 MiB`) | Optional positive safe integer limiting accumulated base64 images per model request. Mount `compaction-image-offload` to log omission of the oldest image occurrences and retry; source attachments remain readable. This does not limit text output. |
| `modelRetryPolicy` | Adapter default (normal, 5 retries, 0.5–10 s) | Optional provider `retryPolicy` for every account model route, validated at load. `dsh-llm-retry` applies it to failed steps and `compaction-basic` to summary requests. |
| `feedbackTools` | `false` | Register feedback submission, owner-scoped receipt queries and attachment downloads. Muse Desktop enables these tools. |
| `generationTools` | `false` | Register five deferred paid generation tools, `video_settings` and `generation_job`; requires `subprocess` and `sandboxPolicy`. Desktop enables them. |
| `generationRequestTimeoutMs` | 60,000 | Quote, submission, query and signing deadline, 1,000–300,000 ms. |
| `generationUploadTimeoutMs` | 1,800,000 | Direct storage upload deadline, 10,000–3,600,000 ms. |
| `generationMaxReplyBytes` | 1,048,576 | Largest generation JSON reply accepted, 1,024–16,777,216 bytes. |
| `generationMaxImageBytes` | 20,971,520 | Largest reference image uploaded. |
| `generationMaxVideoBytes` | 2,147,483,648 | Largest source video uploaded for upscale or subtitle erase. |
| `generationImageModel` | `muse-image` | Image model sent when a call names none. |
| `generationMaxItems` | 24 | Most items one image call submits, 1–100. |
| `generationConcurrency` | 3 | Uploads, quotes, submissions and saved downloads in flight for one call, 1–8. |
| `generationDirectory` | `source/media/generated` | Default save folder inside the Session working folder; slash-separated letters, digits, underscores or hyphens. |
| `generationMaxDownloadBytes` | 2,147,483,648 | Largest output one save downloads; positive safe integer. |
| `generationDownloadTimeoutMs` | 1,800,000 | Download deadline for one saved output, 10,000–3,600,000 ms. |
| `videoBatchMaxEpisodes` | 100 | Most episodes in one video batch, 1–1,000. |
| `videoBatchMaxShots` | 500 | Most shots in one video batch, 1–5,000. |
| `videoBatchConcurrency` | 4 | Shots of one video batch in flight at once, 1–32. |
| `videoBatchPollMs` | 15,000 | Pause between reads of a video batch's in-flight jobs, 1,000–600,000 ms. |
| `videoBatchOverrun` | 0.2 | Share by which spending may pass a video batch's estimate before it stops, 0–10. |
| `mediaTools` | `false` | Register four deferred company media tools; Desktop enables them. |
| `mediaRequestTimeoutMs` | 60,000 | Metadata and receipt deadline in milliseconds, 1,000–120,000. |
| `mediaFileTimeoutMs` | 1,800,000 | Whole file-transfer and consumer deadline, 10,000–3,600,000 ms. |
| `mediaVerifyTimeoutMs` | 1,800,000 | Local helper and complete decoding deadline, 10,000–3,600,000 ms. |
| `mediaMaxReplyBytes` | 1,048,576 | Complete JSON reply cap, 1 KiB–16 MiB. |
| `mediaMaxFileBytes` | 536,870,912 | Per-file import byte cap; positive safe integer. |
| `mediaDirectory` | `source/media/company` | Relative destination with slash-separated letters, digits, underscores or hyphens. |
| `mediaNodePath` | `node` | Private helper Node executable; Desktop supplies its current executable. |
| `mediaFfmpegPath` | `ffmpeg` | Full-decoding executable; Desktop supplies `DSH_FFMPEG_PATH`. |
| `mediaFfprobePath` | `ffprobe` | Metadata executable; Desktop supplies `DSH_FFPROBE_PATH`. |
| `mediaCommandGraceMs` | 1,000 | Process termination grace, 100–30,000 ms. |
| `mediaCommandMaxOutputBytes` | 65,536 | Complete helper report and diagnostic cap, 1 KiB–1 MiB. |
| `mediaMaxPixels` | 67,108,864 | Maximum imported width × height; positive safe integer. |
| `mediaMaxDurationSeconds` | 7,200 | Maximum accepted video duration, 1–86,400 seconds. |
| `douyinDownloadTool` | `false` | Register the deferred data-station `douyin_download` tool; Desktop enables it. |
| `douyinStationPath` | `/data/api/muse-client/douyin` | Absolute route prefix joined to the `baseUrl` origin; slash-separated segments of letters, digits, `.`, `_`, `~` or `-`, without `.` or `..` segments or a trailing slash. |
| `douyinRequestTimeoutMs` | 15,000 | One station request and its complete reply, 1,000–120,000 ms. |
| `douyinLinkTimeoutMs` | 10,000 | One share-link redirect read, 1,000–60,000 ms. |
| `douyinMaxReplyBytes` | 1,048,576 | Complete station JSON reply cap, 1 KiB–16 MiB. |
| `douyinMaxWaitSeconds` | 60 | Largest `wait_seconds`, 0–600. |
| `douyinPollIntervalMs` | 5,000 | Pause between record queries while waiting, 1,000–60,000 ms. |
| `douyinListLimit` | 300 | Records requested by one query, 1–500; the station page holds at most 500. |
| `dataStation` | `false` | Serve the 数据 tab's data-station remote methods and register `data_station_search` and `data_station_requeue` (立即转写); Desktop enables it. |
| `dataStationPath` | `/data/api/muse-client/data` | Absolute member route prefix joined to the `baseUrl` origin, with the same segment rules as `douyinStationPath`. |
| `dataRequestTimeoutMs` | 20,000 | One data-station read or 立即转写 and its complete reply, 1,000–120,000 ms. |
| `dataMaxReplyBytes` | 8,388,608 | Complete ranking or 储备看板 JSON reply cap, 1 KiB–32 MiB. |
| `dataSearchPageSize` | 10 | Works one `data_station_search` call returns, 1–50. |
| `adminConsole` | `true` | Serve the administrator's read-only company remote methods. |
| `adminConsolePath` | `/console/api` | Absolute console JSON route prefix joined to the `baseUrl` origin, with the same segment rules as `douyinStationPath`. |
| `adminRequestTimeoutMs` | 30,000 | Deadline for one console read and its complete reply, from 1,000 to 120,000 milliseconds; also bounds each administrator change request. |
| `administrators` | `true` | Serve full-administrator grants and removals, each confirmed with the gateway administrator password. |
| `generationRecords` | `true` | Serve `generationJobs`, the signed-in account's generation records from the console's copy, within `adminRequestTimeoutMs`. |
| `maskSignInToken` | `true` | Replace the stored Muse sign-in token in every tool result before it is logged or sent to a model. |
| `maskSignInToken` | `true` | Replace the stored Muse sign-in token and stored keys in every tool result before it is logged or sent to a model. |
| `maskCredentialRefs` | `[]` | Credential references whose stored values are masked too. A reference stored for a product feature is listed here by the profile that mounts that feature. |
| `feedbackExcerptChars` | 1,000 | Visible characters per optional related request or answer excerpt, from 100 to 1,200. |
| `activityReportIntervalMs` | 30,000 | Minimum interval between activity reports for one login, from 1,000 to 3,600,000 milliseconds. |
| `activityRequestTimeoutMs` | 5,000 | Best-effort activity request deadline, from 100 to 30,000 milliseconds. |
| `asrRequestTimeoutMs` | 300,000 | Total ceiling for one upload and gateway response, from 10,000 to 1,800,000 milliseconds. |
| `asrUploadIdleTimeoutMs` | 30,000 | Time without the transport reading audio bytes or receiving the reply before an upload times out, from 1,000 to 1,800,000 milliseconds. The total ceiling still applies. |
| `asrQueryTimeoutMs` | 10,000 | Ceiling for one status query and response body, from 1,000 to 30,000 milliseconds, capped by the total ceiling. |
| `remoteAccess` | `false` | Enable the account-bound desktop connector; Muse Desktop enables it. Requires bridge, Connection and Web server providers. |
| `remoteDeviceName` | Unset | Computer name shown in the account's computer list, 1 to 80 characters without control characters; unset uses the operating-system host name. |
| `remoteChunkBytes` | 32,768 | Acknowledged chunk size, from 1,024 to 32,768 bytes. |
| `remoteAckTimeoutMs` | 15,000 | Handshake and acknowledgement deadline, from 1,000 to 120,000 milliseconds. |
| `remoteReconnectMaxIntervalMs` | 60,000 | Maximum network reconnection interval, from 1,000 to 300,000 milliseconds. |

The [configuration catalog](../../../docs/config-catalog.md) is generated from plugin schemas. Mount `tools`, `llm`, `sessionProjections`, `agentDefaultModel` and `sessions` before this plugin; the Desktop Host composition supplies these required services. This package is included in the Desktop Host profile and is not a standalone application launcher.

### Desktop access from the website

When remote access is enabled, signing in or restoring the saved account starts an outbound connection. Sign in to the same account on the website to use the desktop's sessions, files and progress. The website displays **您的电脑上的 Muse 未启动** while offline and checks for reconnection. It starts no substitute cloud agent. Each installation sends its persistent UUID, hostname and operating system. Several computers can stay connected to the same account; the website selects one and keeps every tab bound to that computer. Its switch link opens the computer list in a new tab. Sessions and files remain local to each installation.

The connector exchanges the existing Host bootstrap URL for a private Host cookie at the address the Web server listens on: loopback on a desktop, the private network address on a cloud host. Both that cookie and the Muse session stay in HTTP headers. Switching accounts awaits closure of the old transport. Logout detaches before contacting the gateway; a failed logout keeps that saved revision paused until a new login. Closing a browser stream removes its observer without cancelling agent work or retrying a submitted request. Revocation and expiry close access. A refused connection does not retry: a `rejected` control message, close code 1008, or an HTTP 401 or 403 upgrade response stops reconnection, while other handshake failures such as HTTP 429 or 5xx keep the backoff. After a refusal the Host verifies the saved login once. A login the gateway no longer accepts is removed, and account status reads signed out with `expired: true` until a new login or sign-out; a login it still accepts stays saved, and the connection stays stopped until the next login or restart.

Committed human input in a root turn sends a best-effort `task-start` marker to `/api/muse.activity` for administrator usage statistics. Goal continuations, subagents, saved history and model-catalog refreshes do not report activity. Reports contain no task identifiers, titles, paths, messages or client timestamps; the gateway records its own time. The Host captures and rechecks the saved login revision, throttles each login with `activityReportIntervalMs`, and bounds requests with `activityRequestTimeoutMs`. Overlapping root turns coalesce, with at most one pending account capture and one pending network request. Reporting never delays a task, retries failed writes or persists a delivery queue; offline activity may therefore be absent. Plugin unload aborts and awaits pending reporting.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The authenticated `museAccount` Remote namespace carries [Settings UI](../../client/ui-muse-account/README.md) calls to the Host account controller. The controller sends credentials to the configured gateway, confirms the returned identity, and atomically saves an origin-bound cookie in the product home. Its Remote responses contain fixed error categories and account identity, never the password or cookie.

Account gateway requests resolve the current global fetch when no transport is injected; an explicitly injected transport remains fixed for the client lifetime.

Verified account status exposes administrator navigation only when the current gateway returns strict `admin: true` and the exact `/admin` path. The Host converts that path to its configured origin; it discards other administrator destinations. Locally cached status never reports administrator navigation, and login persistence stores only username, environment and workspace label beside the existing session fields.

The authenticated `museAccount.details` Remote reads `/api/muse.account/details` with the saved cookie, validates a response of at most 4 MiB, and discards private and unrecognized fields. A login revision change before completion rejects the result. The gateway authenticates ownership; callers cannot select another account. Direct and leased Muse model routes send one content-free terminal receipt to `/api/muse.account/usage` using the login captured with their prepared route and the existing request UUID. Relay requests are recorded by the gateway and are not reported again by Desktop. Direct receipts contain only route identifiers, status and validated counters; they never contain messages, session identifiers or supplier credentials. Receipt work does not delay or retry model output, and Host disposal cancels and drains in-flight reports.

The authenticated `museAccount.feedback` Remote receives Typert-validated identifiers and ratings, verifies the live feedback target, captures the origin-bound account revision, and rechecks it after preparing the text. It sends one same-origin JSON POST to `/api/muse.feedback` with the captured cookie and Origin header, without following redirects or retrying unknown writes. A receipt must match the username and exact submitted title, body, and category. Switching accounts during submission reports an account-change result; check the original account inbox. Muse Desktop disables the upstream Session-log delivery plugin. The typed Host `/feedback <text>` command retains its local recording behavior.

The Host-only `MuseAsrClient` reads the same saved account session for the `audio_transcribe` tool. A submit carries the receipt's optional `X-Muse-Asr-Purpose` (`subtitles` or `screenplay`); a query uses the existing account-scoped job ID. Omission preserves legacy routing. The client validates optional purpose, actual service version, accepted-queue state, fixed error categories, bounded provider diagnostics, and recovery instructions. Unknown metadata remains absent; purpose never implies a historical service version. Sentence and word timestamps remain in seconds, with invalid spans refused. Desktop exposes no provider keys, resource picker, or TOS credentials. Missing account login, gateway, or server ASR configuration has an explicit failure. The server deployment and task limits are documented in [`services/muse-accounts`](../../../services/muse-accounts/README.md).

Host transcription calls accept a caller cancellation signal alongside the request timeout. They abort uploads and response reads, preserve the caller’s cancellation reason, and await transport or unread-body cleanup before settling. Cancellation does not revoke an already accepted gateway job.

Transcription refusals distinguish queue capacity, upload contention, account request rate, provider service limits, daily account quota, and idempotency conflicts. The client keeps validated `Retry-After` seconds and only safe diagnostic categories, operation, HTTP status, and numeric provider code; it discards response bodies, signed URLs, account/resource identities, and credentials. It never retries a submission inside an HTTP call; the receipt-owning tool controls explicit recovery.

No runtime invariant companion is published because the account controller and model registry own the observable account and routing state.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [MCP client](../../mcp/mcp-client/README.md) — server-qualified tool names and lifecycle.
- [Desktop composition](../../../apps/desktop/README.md) — the shipped application profile.
- [Built-in KB removal](../../../docs/upgrade-guide/v0.2.1-alpha.1/muse-account-kb-removal/guide.md) — removed tools and custom MCP configuration.

-----

<a id="model-experience"></a>
## Model Experience

### Request context and condition

#### What the model sees

Model requests use the selected account provider and model. Optional account search returns validated sources through the existing `web_search` tool. With `douyinDownloadTool`, the deferred [`douyin_download`](../../../docs/tool-catalog.md#deepseek-aidsh-muse-account) schema describes data-station Douyin downloads in Chinese; its results contain work states, public storage addresses and fixed failure codes. With `dataStation`, the deferred `data_station_search` schema describes the whole-collection search in Chinese; one page of results is compact JSON of at most `dataSearchPageSize` works. The package contributes no account-status or knowledge-base tool schemas. Passwords and cookies stay outside tool arguments and results. When the configured model image budget is exceeded, the composed image-offload executor logs placeholders for the oldest image occurrences; the model can read their original attachments again.

#### Token effect

With `feedbackTools` enabled in Muse Desktop, submission and status schemas join the model request, and tool discovery loads the attachment download schema on demand. Feedback results enter normal tool history. With feedback and media tools disabled, the package adds no tool schemas or system-prompt text. Enabling `mediaTools` registers four deferred schemas; discovery controls admission, while accepted results enter ordinary logged tool history. Enabling `generationTools` registers seven deferred schemas; each call returns per-item job IDs and references only, a save returns relative paths and per-item codes, and `generation_job` list pages hold at most 50 rows with prompt previews of at most 120 characters. A video batch view lists every episode, about 140 bytes each and under 16 KB for 100 episodes, and one short end notice per batch run enters the conversation. Enabling `douyinDownloadTool` registers one deferred schema; a whole-series result lists every returned episode with its address, so up to `douyinListLimit` work entries enter tool history. Optional account search uses the existing web tool schema and appends its returned sources to the conversation.

#### KV Cache effect

Account settings and status remain Host and Client data. The official account routes `deepseek-flash` and `deepseek-v4.1-flash-261017` keep changed system text in conversation order, preserving the earlier request prefix. Other account routes keep their declared prompt behavior; tool additions remain subject to each route's tool-history support. Model selection still determines which provider cache can be reused.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits apply to the bundled Desktop account flow.

- **Same-user file access** — the saved cookie is outside the model conversation, but an agent process running as the same OS user may be able to read the session file through file tools. UI and Remote routing do not provide complete isolation; stronger separation requires OS credential storage, a separate account, or narrower sandbox read permissions. `maskSignInToken` keeps a token that was read this way out of tool results, but a token the agent encodes or transforms before printing is not recognized, and the agent's own commands can still send requests with it.
- **Gateway dependency** — account-authorized models, web search and speech require matching deployed gateway services. Source packaging alone does not enable them.
- **Usage coverage** — account history may still contain direct-route counts that older clients reported; those are client reports, not supplier billing records. Historical calls before tracking are not reconstructed.
- **Saved generation results** — `generation_job` save writes outputs into the working folder but does not import them into the asset library or write a source receipt as company-media import does; cards preview outputs through the gateway's signed links. The Host writes saved files with its own filesystem calls after checking the Session's file policy, not through a confined helper process like company-media import, so saving supports only a working folder on the Host's local filesystem; FFprobe and FFmpeg run confined.
- **Video batch records** — batch files stay under the account home of the Host that ran them and are never pruned; an awaiting batch stays until `video_batch stop` drops it. The end notice waits in an idle conversation until its next turn. A read-back the gateway refuses leaves the shot uncertain until the batch runs again, and a written request the gateway never received becomes that shot's submission when it is read back. A shot whose job ended `uncertain` is not read again by the batch; `generation_job` reads that job.
- **Data-station dependency** — `douyin_download` requires the data station's account-token routes under `douyinStationPath` and its team list. Without them, every action reports `unavailable` or `team-access-required`; no local downloader takes over.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
