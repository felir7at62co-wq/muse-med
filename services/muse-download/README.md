---
description: "Server-side Hongguo and optional Fanqie downloads with account-owned novel jobs and short-lived file links."
kind: "package-reference"
---

# Muse download

English | [中文](README.zh.md)

## Summary

The service downloads Hongguo dramas and optional Fanqie novels and issues short-lived links. Hongguo episodes are shared; novel jobs and results belong to each account. The authenticated gateway supplies identity over a protected Unix socket. Novel requests require explicit book selection and verify the current published directory, without claiming the author has finished the book.

Both engines load the existing plugins unchanged. Paid, VIP and otherwise restricted novel content is refused. The service does not switch sources, proxy modes or accounts to evade rejection.

## Interface

Requests are `POST` with a JSON object as the body, so an account never appears in an address. HTTP 200 carries the object asked for. HTTP 4xx is a refusal the caller can act on, as `{ok: false, code, reason}`: `reason` is a Chinese sentence for a person, and a name that matched no single drama also carries `candidates` (`series_id`, `title`, `episodes`). HTTP 500 is a fault of the service.

| Request | Body | Answer |
|---|---|---|
| `POST /v1/start` | `account`, one of `title`, `series_id`, `url`; optional `episodes`, `quality`, `pages`, `client`, `agent` | The new job, at once |
| `POST /v1/job` | `account`, `job_id` | One job |
| `POST /v1/jobs` | `account`; optional `state`, `limit` (at most 50), `cursor` (`next` of the page before) | The account's jobs, newest first |
| `POST /v1/links` | `account`, `job_id`; optional `episodes`, `ttl_sec`, `loopback` | Time-limited links |
| `POST /v1/stop` | `account`, `job_id` | The stopped job |
| `POST /v1/usage` | optional `from`, `to` (milliseconds), `account_id` | Usage per person |
| `GET /v1/status` | | What the service is doing now |
| `GET /healthz` | | Liveness |

`account` is `{id, name}`; `name` is optional. `episodes` is a list of episode numbers and means all when omitted. `quality` is `auto`, `720p` or `1080p`. `client` is `cloud`, `mcp`, `desktop`, `cli` or `test` and decides who starts first. `pages` is how many search result pages a name may read, 1 to 3, default 1. `agent` is the calling program's own name, kept as a remark in usage.

A job carries `job_id`, `state` with `state_text`, `series`, `found` (how the drama was found), `requested_episodes`, `done_episodes`, `reused` and `fetched` (episodes taken from storage and episodes downloaded for this job), `failed` (episode, code and reason, with `expected_seconds` and `seconds` when the episode came out shorter than Hongguo states), `preview_suspected_episodes` with `preview_notice`, and `episodes` with each stored episode's real `seconds`, the `expected_seconds` Hongguo states, `bytes`, size and `expires_at`. A queued job says what it waits for in `waiting_for`; a job that ended early says why in `code` and `reason`.

States: `queued`, `running`, `done`, `partial` (some episodes failed or the daily limit was reached), `refused` (Hongguo refused this server), `failed`, `stopped`, and `interrupted` (the service restarted; ask again and it continues from the stored episodes). A job that failed with code `series_unavailable` means Hongguo no longer offers the drama: it is not a network failure, and the service does not try it again.

Refusal codes: `invalid_request` (400); `not_found`, `title_not_found`, `episode_not_found` (404); `title_ambiguous`, `title_not_exact` (409); `search_failed` (424); `search_refused`, `search_paused`, `search_pending` (429). `search_pending` means the name search did not answer within the wait limit; the search goes on and its answer is kept, so the same request a little later is answered at once.

A link answer lists one item per stored episode (`episode`, `url`, `expires_at`, `bytes`, `sha256`, `seconds`, `preview_suspected`) and `missing` for the episodes not stored. A link never outlives its episode. Never log a link.

## Name search

A name goes through the engine's own Hongguo App search, which signs requests with the same anonymous device as downloads. Only one drama with exactly that name downloads, and the answer says which drama it was; otherwise the answer is `title_ambiguous`, `title_not_exact` or `title_not_found` with the candidates, and nothing is downloaded. Later result pages are read only when the request asks for them and only while no exact name has turned up. Each page read is kept in the database, so the same name is not searched twice: for a day when a kept page has a drama of exactly that name, and for an hour when none has, so a drama Hongguo has just added is found soon.

## Sharing and the gate

An episode of a drama at a quality is stored once. A job counts what is stored as its own and waits only for the rest; a job whose episodes are all stored finishes at once and sends nothing to Hongguo. Jobs that want the same drama and quality share one download.

Every request to Hongguo, searches included, takes its turn at one gate: a set number of dramas at once, a set number of requests per minute spaced evenly, and a daily episode limit. Cloud jobs start before members' jobs, and those before tests. While another user's process on the machine is downloading from Hongguo, and for a minute after, new batches wait; this is how cloud Muse's own downloads go first until they come through this service.

## Refusals

HTTP 403, 429 or 444, or the engine reporting that the signature or the anonymous device was rejected, is a refusal: Hongguo does not want this server's requests, whatever the drama. The jobs of that download stop where they are with state `refused` and a message in plain words, the refusal is recorded, and the gate closes for the configured time. Nothing is retried. After that time one drama goes through as a trial, and the gate opens fully when it stores an episode. A refused search closes the gate for downloads too.

## Honest delivery

Each stored episode is listed with its real length. An episode clearly shorter than the length Hongguo states for it is marked `preview_suspected`, and the job and link answers name those episodes in `preview_notice`. The verdict is the plugin's; it marks and never blocks. An episode without a stated length is never marked, and short or equally long episodes alone are no sign: some dramas are cut into episodes of half a minute. An episode the engine rejects because it came out shorter than Hongguo states is not stored; the job lists it in `failed` with both lengths.

## Storage

- `local` keeps episodes in a private directory and signs its own links (`/f/<token>`), served by a loopback listener with byte ranges. A reverse proxy makes them reachable from outside; `loopback: true` asks for an address for a program on the same machine. Machines without production storage keys use it.
- `tos` keeps episodes in the bucket under one prefix that has no anonymous-read rule, so they are readable only through a signed link. Episodes are uploaded as a stream and the local file is removed; nothing stays on the local disk. It needs `../muse-accounts/tos-client.mjs` and the `FW_TOS_*` variables. The storage key needs to upload, read (with HEAD) and delete objects under that prefix and nothing else: no listing, no other prefix and no bucket settings.

The service sets nothing on the bucket. Every hour it deletes the episodes whose keeping time is over, forgets old searches, clears download leftovers, and asks for one stored episode without a signature; if that read succeeds, `GET /v1/status` and the log say so. New downloads wait while the disk has less free space than the configured floor.

## Usage

Nothing is charged. `POST /v1/usage` adds up, per person, jobs, dramas, episodes downloaded for them, episodes they got from storage, bytes downloaded and refusals, and lists their jobs. The numbers come from the service's own database.

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `MUSE_DL_DATA_DIR` | Directory for the database, the link secret, local episodes and work files | required |
| `MUSE_DL_SOCKET`, `MUSE_DL_SOCKET_MODE` | Unix socket of the interface and its file mode | required, `660` |
| `MUSE_DL_ENGINE_DIR` | The plugin copy to load | required |
| `MUSE_DL_SUBPROCESS_MODULE`, `MUSE_DL_CORDIS_MODULE` | Entry file of `@deepseek-ai/dsh-subprocess-local`, and of Cordis when it is not the one that module resolves | required, optional |
| `MUSE_DL_FFMPEG`, `MUSE_DL_FFPROBE`, `MUSE_DL_BYTEVC2` | Executables the plugin runs | the plugin's own |
| `MUSE_DL_STORAGE` | `local` or `tos` | `local` |
| `MUSE_DL_FILES_PORT`, `MUSE_DL_PUBLIC_BASE` | Loopback port of the file listener and the address prefix of links; `local` only | required |
| `MUSE_DL_TOS_PREFIX` | Bucket prefix; `tos` only | `muse-download` |
| `MUSE_DL_MAX_ACTIVE`, `MUSE_DL_PER_MINUTE` | Dramas at once, requests per minute | `1`, `60` |
| `MUSE_DL_DAILY_EPISODES` | Episodes downloaded per day; `0` is no limit | `20` |
| `MUSE_DL_PAUSE_MINUTES` | How long the gate stays closed after a refusal | `30` |
| `MUSE_DL_QUIET_SECONDS`, `MUSE_DL_BUSY_PATTERNS` | How long other downloads must be quiet, and the words that mark their processes; empty turns the watch off | `60`, `hongguo-sdk-playback,/hongguo-` |
| `MUSE_DL_RETAIN_DAYS` | Days an episode is kept | `7` |
| `MUSE_DL_MIN_FREE_GB` | Free disk space below which new downloads wait | `25` |
| `MUSE_DL_LINK_TTL_SEC`, `MUSE_DL_MAX_LINK_TTL_SEC` | Default and longest link time | `3600`, `86400` |
| `MUSE_DL_SEARCH_PAGES`, `MUSE_DL_SEARCH_CACHE_HOURS`, `MUSE_DL_SEARCH_MISS_CACHE_MINUTES`, `MUSE_DL_SEARCH_WAIT_SEC` | Furthest result page a request may ask for, hours a search with an exact name is kept, minutes a search without one is kept, seconds `start` waits for a search | `3`, `24`, `60`, `10` |
| `MUSE_DL_QUALITY`, `MUSE_DL_BATCH`, `MUSE_DL_MAX_EPISODES`, `MUSE_DL_SWEEP_MINUTES` | Default quality, episodes per engine call, episodes per job, minutes between housekeeping runs | `auto`, `5`, `2000`, `60` |

A missing or malformed value stops the start with a message that names the variable.

## Running

`node server.mjs` starts the service. It needs Node 22.19 or later, a built checkout that provides `@deepseek-ai/dsh-subprocess-local` and the packages the plugin imports, and ffmpeg with ffprobe. Run it as its own user: the watch for other downloads ignores processes of the service's user. Whoever can open the socket file can act for any account, so give the socket's group only to the gateway and the console. A restart marks open jobs `interrupted` and requests nothing from Hongguo for them.

## Updating the engine

1. The plugin is updated in the repository from upstream. Read the diff first. Anything that bypasses unlocking or payment, uses an account or cookie, changes address or adds a proxy, disguises the source, or goes through a third-party parser is not taken and is reported.
2. Copy the new plugin directory next to the copies already on the server, under a name with its version and revision.
3. Try it against Hongguo with three dramas and two episodes each: `node verify-engine.mjs --engine <new copy> --subprocess <module> --work <new empty dir> <drama> <drama> <drama>`. The report lists each episode's real length and how many episodes and requests the run cost; it stops at the first refusal.
4. Point `MUSE_DL_ENGINE_DIR` at the new copy and restart the service. Stored episodes stay; `GET /v1/status` shows the engine revision.
5. If downloads go wrong, point back to the earlier copy and restart. Keep the earlier copy until the new one has run for a few days.

## Tests

`node --test` in this directory runs the whole service on a stand-in engine with no network: `testing.mjs` exports `startTestService`, which other services' tests can start and reach over a socket. Name matching and preview verdicts in the tests are the plugin's real functions.

## Novel downloads

The optional novel engine lives in this service. Set `MUSE_DL_NOVEL_ENGINE_DIR` to the absolute path of its bundled `novel-engine` directory, `MUSE_DL_NOVEL_PYTHON` to an isolated Python 3 interpreter and `MUSE_DL_NOVEL_APPROVED_CATALOG` to an operator-controlled, read-only licensed catalog. Only Python standard modules are needed for novels. Subprocess and Cordis are shared with Hongguo. Leave all three unset to keep novels disabled. An invalid runtime or catalog fails startup. Check `GET /v1/status` for `capabilities.novels` before offering tools.

The protected socket accepts the following POST routes. Every body requires the gateway-injected `account: {id, name?}`. Do not forward model-supplied identity, paths, source selection, runtime settings or credentials. Unknown fields are rejected. Book IDs are 10–24 digit strings; supported URLs are official `https://fanqienovel.com/page/<bookId>` pages. Only one book is handled per request.

| Route under `/v1/novels/` | Parameters besides account | Result |
|---|---|---|
| `search` | `query`; optional `author`, `passback` | Bounded title/author candidates and pagination; never auto-selects a book |
| `info` | `bookId` or `url`; optional `offset`, `limit`, `catalog_sha256` | Fresh directory count, SHA-256 and observation time; safe chapter IDs/titles with `page.nextOffset` |
| `submit` | `bookId` or `url`, `request_id`; optional `expected_catalog_sha256` | An account-owned job, immediately |
| `job` | `job_id` | Only that account's job |
| `links` | `job_id`; optional `ttl_sec` | Short-lived TXT URL, byte count and SHA-256 for a completed, unexpired job |
| `stop` | `job_id` | Waits for execution and cleanup; completed jobs remain completed |

Search accepts a title or author query; an optional author is an exact candidate filter. `info` defaults to 50 chapters per page. Later offsets require the first page's `catalog_sha256`; each page reads the source again and rejects a changed directory. Directory reads always report `downloadVerified: false` and `complete: false`. `scope: current-published-directory` is distinct from a finished work: the existing engine does not expose a reliable completion flag, so `bookFinished` is null.

Keep the same `request_id` for one operation across disconnects and retries. It accepts 1–128 ASCII letters, digits, underscores or hyphens. The same account/key/parameters return the same job, including failure; changed parameters return `idempotency_conflict`. A new key with an explicit matching directory digest can reuse that account's verified, unexpired file and reports `reused: true`; this does not refresh the source or grant access to another account. Ask for `info` when a current directory is required. Requests without an exact retained version perform a new directory check. Temporary delivery jobs and files expire; this is not a second library, bookshelf or version catalog.

Job states are queued, running, done, failed, refused, stopped, interrupted and expired. Only done reports `complete: true`, `downloadVerified: true` and artifact bytes/SHA-256/expiry. HTTP 200 can carry a failed job: inspect state/code/reason. Direct request failures use `{ok:false,code,reason}` with a fixed safe explanation: invalid_request, not_found, busy, idempotency_conflict, not_ready, expired, authorization_required, source_refused, source_failed, catalog_changed, invalid_catalog, invalid_download or internal_error. Other accounts' jobs look absent. A restart marks unfinished jobs interrupted and cleans abandoned staging/publication files; it does not resume source access.

Only approved offline editions with perpetual company TXT redistribution rights may be supplied. The operator must verify the rights and catalogue completeness before ingestion. The engine checks the grant marker and evidence reference, never signs in or contacts a platform, and rejects unlisted IDs. The service verifies the directory before and after assembly, ordered chapters, UTF-8 bytes and digests. The browser uses the console's own session and CSRF. A stale directory returns HTTP 409 there, even when the private API returns 422.

TXT files use the existing local HMAC delivery and a controlled loopback file listener, with `text/plain; charset=utf-8`, `<bookId>.txt`, `nosniff` and no-store headers. Hongguo local storage shares its listener. With Hongguo TOS storage, additionally set `MUSE_DL_NOVEL_FILES_PORT` and `MUSE_DL_NOVEL_PUBLIC_BASE`: novels then use a separate private local directory and listener; Hongguo TOS behavior remains unchanged. Novel TXT is not sent directly through the existing video-oriented TOS links. A valid TXT URL is a transferable bearer credential until its expiry; only issuance is account-bound. Do not log URLs/tokens. Public responses and service logs omit body text, local paths, devices, keys and raw engine diagnostics. The unchanged Desktop plugin still returns local workspace paths to its original caller; this service does not forward those results.

| Novel setting suffix after `MUSE_DL_NOVEL_` | Default | Limit or meaning |
|---|---|---|
| `MAX_ACTIVE`, `MAX_PENDING`, `MAX_PER_ACCOUNT` | 1, 64, 8 | Concurrent engine calls, waiting calls, calls per account |
| `MAX_JOBS`, `MAX_STORED_MIB`, `MAX_BOOK_MIB`, `MAX_CHAPTER_MIB` | 1000, 1024, 128, 2 | Retained jobs and byte budgets; reservations count before fetching |
| `MAX_CATALOG_CHAPTERS`, `CATALOG_PAGE_SIZE` | 20000, 200 | Accepted full directory size and maximum page size |
| `MIN_FREE_MIB` | 256 | Free disk reserve, in addition to an in-flight book reservation |
| `TIMEOUT_SEC`, `SEARCH_TIMEOUT_SEC`, `REQUEST_TIMEOUT_SEC` | 1800, 45, 30 | Total engine operation, search, and source request deadlines |
| `REFUSAL_MINUTES` | 30 | Persistent source refusal cooldown |
| `RETAIN_DAYS`, `LINK_TTL_SEC`, `MAX_LINK_TTL_SEC` | 7, 300, 3600 | File retention and short link lifetimes; links never outlive files |

A sweep removes expired files and forgotten terminal jobs, and retries uncertain publication cleanup without exposing links. Data-station originals, immutable versions and member bookshelves remain owned by the existing service. This path does not read its private files, create placeholders, trigger its downloads or use its special modes. Existing library transport and client workspace saving need their own authenticated adaptation; the old 20 MiB client limit does not become 128 MiB by exposing this API. Runtime, Linux deployment, real source access and bucket/proxy configuration require separate release validation.

`novel-testing.mjs` exports `startNovelTestService` for offline socket integration. It uses the real FanqieClient with a fake managed subprocess and invented books, plus the original fake Hongguo service. `node --test` in this directory exercises the service without contacting sources. These fixtures are not evidence of live content authorization, production deployment or real-source completeness.
