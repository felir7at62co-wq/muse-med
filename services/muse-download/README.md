---
description: "Serve verified Fanqie and Qimao chapter ranges privately or run the combined Hongguo and offline service."
kind: "package-reference"
---

# Muse download

English | [中文](README.zh.md)

## Summary

Use the novel-only deployment to issue short-lived TXT links for selected Fanqie and Qimao chapters. The combined deployment serves shared Hongguo episodes and optional offline Fanqie books. The authenticated gateway supplies the account over a protected Unix socket. Novel jobs and files belong to that account.

Both deployments refuse paid, VIP and restricted chapters. A platform refusal stops the work without switching sources, accounts or network routes.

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

`account` is `{id, name}`; `name` is optional. `episodes` is a list of episode numbers and means all when omitted. `quality` is `auto`, `720p` or `1080p`. `client` is `cloud`, `mcp`, `console`, `desktop`, `cli` or `test` and decides who starts first. `pages` is how many search result pages a name may read, 1 to 3, default 1. `agent` is the calling program's own name, kept as a remark in usage.

A job carries `job_id`, `state` with `state_text`, `series`, `found` (how the drama was found), `requested_episodes`, `done_episodes`, `reused` and `fetched` (episodes taken from storage and episodes downloaded for this job), `failed` (episode, code and reason, with `expected_seconds` and `seconds` when the episode came out shorter than Hongguo states), `preview_suspected_episodes` with `preview_notice`, and `episodes` with each stored episode's real `seconds`, the `expected_seconds` Hongguo states, `bytes`, size and `expires_at`. A queued job says what it waits for in `waiting_for`; a job that ended early says why in `code` and `reason`.

States: `queued`, `running`, `done`, `partial` (some episodes failed or the daily limit was reached), `refused` (Hongguo refused this server), `failed`, `stopped`, and `interrupted` (the service restarted; ask again and it continues from the stored episodes). A job that failed with code `series_unavailable` means Hongguo no longer offers the drama: it is not a network failure, and the service does not try it again.

Refusal codes: `invalid_request` (400); `not_found`, `title_not_found`, `episode_not_found` (404); `title_ambiguous`, `title_not_exact` (409); `search_failed` (424); `search_refused`, `search_paused`, `search_pending` (429). `search_pending` means the name search did not answer within the wait limit; the search goes on and its answer is kept, so the same request a little later is answered at once.

A link answer lists one item per stored episode (`episode`, `url`, `expires_at`, `bytes`, `sha256`, `seconds`, `preview_suspected`) and `missing` for the episodes not stored. A link never outlives its episode. Never log a link.

For agent downloads, use an account linked to Feishu. Select Hongguo downloads on the consent page or request only `dl.use`. Refreshing an existing connection cannot add this permission. Reading Hongguo charts does not grant downloads.

Omit `episodes` to request the entire series. Development sets `MUSE_DL_DAILY_EPISODES=0`. There is no daily or per-member download count cap. The default page size of 20 in `dl_jobs` only affects listing. On hosts configured with a positive daily limit, all members share that allowance. If `daily_limit` stops the job, collect the available links and check `missing`. After local midnight, submit a new job with the same series ID and quality to reuse unexpired episodes.

In `public` mode, the service reads the official player’s declared total and open episode count. If only the first three of 83 episodes are open, it requests only those three. A whole-series request reports `partial` with `public_preview_only` and lists episodes 4–83 as missing. `dl_job.failed` identifies attempted episodes that failed. An error stops the job without trying a different source.

## Name search

A name goes through the engine's own Hongguo App search, which signs requests with the same anonymous device as downloads. Only one drama with exactly that name downloads, and the answer says which drama it was; otherwise the answer is `title_ambiguous`, `title_not_exact` or `title_not_found` with the candidates, and nothing is downloaded. Later result pages are read only when the request asks for them and only while no exact name has turned up. Each page read is kept in the database, so the same name is not searched twice: for a day when a kept page has a drama of exactly that name, and for an hour when none has, so a drama Hongguo has just added is found soon.

In public mode, when a successful search misses the title, the service checks the same member’s confirmed downloads. Only an identical full title with a requested episode still in storage can match. The result marks this as `found.source=own_catalog`. A conflict between series IDs returns candidates without starting a job. A refusal or failed search never uses this fallback. A search result cannot replace the public catalog’s episode count or title. Check the series page or use its ID if the title cannot be confirmed.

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

The following engine and media settings apply to the default combined deployment. See [Novel downloads](#novel-downloads) for the standalone settings.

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
| `MUSE_DL_HONGGUO_NETWORK` | The development example sets `off` to reject new jobs with `drama_offline` while allowing retrieval of existing jobs and files. Host egress rules are separate. | `on` |
| `MUSE_DL_HONGGUO_SOURCE` | `public` uses the official player’s open episodes only. Development selects this mode. `legacy` uses the bundled engine. | `legacy` |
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

`node server.mjs` starts the service. For combined mode, the runtime needs Node 22.19 or later, a built checkout that provides `@deepseek-ai/dsh-subprocess-local` and the packages the plugin imports, and ffmpeg with ffprobe. Run it as its own user: the watch for other downloads ignores processes of the service's user. Whoever can open the socket file can act for any account, so give the socket's group only to the gateway and the console. A restart marks open jobs `interrupted` and requests nothing from Hongguo for them. The [dev deployment](../../deploy/dev/README.md#optional-hongguo-drama-service) runs it from a runtime pack as a unit that reaches loopback only.

## Updating the engine

1. The plugin is updated in the repository from upstream. Read the diff first. Anything that bypasses unlocking or payment, uses an account or cookie, changes address or adds a proxy, disguises the source, or goes through a third-party parser is not taken and is reported.
2. Copy the new plugin directory next to the copies already on the server, under a name with its version and revision.
3. Try it against Hongguo with three dramas and two episodes each: `node verify-engine.mjs --engine <new copy> --subprocess <module> --work <new empty dir> <drama> <drama> <drama>`. The report lists each episode's real length and how many episodes and requests the run cost; it stops at the first refusal.
4. Point `MUSE_DL_ENGINE_DIR` at the new copy and restart the service. Stored episodes stay; `GET /v1/status` shows the engine revision.
5. If downloads go wrong, point back to the earlier copy and restart. Keep the earlier copy until the new one has run for a few days.

## Tests

`node --test` in this directory runs the whole service on a stand-in engine with no network: `testing.mjs` exports `startTestService`, which other services' tests can start and reach over a socket. Name matching and preview verdicts in the tests are the plugin's real functions.

## Novel downloads

Set `MUSE_DL_MODE=novels`, `MUSE_DL_NOVEL_MODE=web` and `MUSE_DL_STORAGE=local` for Fanqie and Qimao. This deployment needs Node 22.19 or later, Python 3.9 or later with its standard library and a trusted CA bundle. It does not load a Hongguo plugin, Cordis, media binaries or a device client. Use the [development templates](../../deploy/dev/novels/novels.env.example) for the socket, file listener, private directory and interpreter. Only the gateway may connect to the socket. Confirm `GET /v1/status` reports mode `novels` and `capabilities.novels` supports paging, chapter ranges and member access before starting the gateway.

Website access defaults to off. Enable it only for authorized use, after the deployment owner has approved the first real request on that network. The isolated Python child reads one HTTPS resource on `fanqienovel.com`, `novel.snssdk.com` (Fanqie keyword search only) or `www.qimao.com` at a time. It follows no redirects and receives no account, browser state, arbitrary URL or credentials. It accepts complete, identifiable free chapters only. Confirm rights to use and distribute the selected work separately.

The Fanqie reader matches the visible paragraphs against the same chapter's declared content and length. It counts nested paragraphs once. Only a confirmed, free web chapter with the exact declared display face can use the [character table](novel-engine/python/display/fanqie.json). Keep its [MIT notice, attribution and CC BY-SA 4.0 terms](novel-engine/python/display/LICENSE.txt) with that data. An unknown face with unreadable characters stops delivery. Qimao checks the visible paragraphs against the page's chapter record. The service does not claim equivalence to an app or another edition.

### Finding the original

Set `search_in: "platform"` to send a public title keyword to the selected source. This is a separate lookup with no automatic fallback. A result with `match: platform` is a candidate only. Use the same query, source, filter and mode with the returned cursor. Without this option title searches stay in the catalog.

`MUSE_DL_NOVEL_INDEX` optionally names a reviewed UTF-8 JSON file up to 16 MiB, read at startup. Use a regular file without group or public write permission. Supply `version: 1`, an array of `books` with `source`, string `bookId`, `title` and `author`, and optionally `originalTitle` and `chapterCount`. Use `hongguo` for approved metadata linking a drama to a novel. Keep all IDs as strings.

```json
{
  "version": 1,
  "books": [{"source":"fanqie","bookId":"7555555555555555551","title":"纸桥","author":"测试笔名"}],
  "hongguo": [{
    "series": {"id":"9223372036854775818","title":"改编名","related_novel_book_id":"7555555555555555551","novel":{"book_id":"7555555555555555551","title":"纸桥"}},
    "verified": {"source":"fanqie","bookId":"7555555555555555551"}
  }]
}
```

This example is invented. Supply only the indicated fields. A flat record can use `series_id_str` and `series_title` in place of `series.id` and `series.title`, with the related book fields beside them. At least one of `related_novel_book_id` and `novel` is required. A reviewed `verified` link must name an indexed book and agree with the reported IDs and novel title. Only a verified match can return a book. Missing, pending and contradictory links return `not_found`, `pending` and `conflict` respectively. Matching titles alone establish no relationship. There is no Hongguo client or video request here.

`MUSE_DL_NOVEL_APPROVED_CATALOG` optionally names the existing read-only version-one Fanqie edition file. The operator checks completeness, evidence and company TXT redistribution rights. The loader accepts only `perpetual-company-txt-redistribution-v1` with an evidence reference. These IDs are bound at startup to the licensed copy, even when the network is off. The result marks `edition: approved` and `info` reports `scope: approved-edition`. A change of body changes the directory digest. An invalid grant or changed identity fails closed. A website refusal never triggers a switch to a local edition.

### Private operations

The gateway supplies `account: {id, name?}` in each of these POST bodies. Never pass model-selected identity, paths or runtime settings. For search, info and submit in web mode, `source` defaults to `fanqie`. Specify `qimao` to use Qimao. Use one book ID or its official HTTPS book page. Fanqie uses `/page/<bookId>` with 10–24 digits. Qimao uses `/shuku/<bookId>/` with 1–24 digits and an optional `_0` suffix.

| Route under `/v1/novels/` | Other inputs | Result |
|---|---|---|
| `search` | `query` or `hongguo_series_id`, optional `author` and `passback` | Book ID lookup, title or author candidates from the index, or an explicit series link |
| `info` | `bookId` or `url`, optional `offset`, `limit`, `catalog_sha256` | Ordered directory, chapter accessibility, count and SHA-256 |
| `submit` | `bookId` or `url`, `request_id`, optional `expected_catalog_sha256` and paired `from_chapter`, `to_chapter` | Immediate account-owned job |
| `job` | `job_id` | Current state, range, verified bytes or failure details |
| `links` | `job_id`, optional `ttl_sec` | One temporary private TXT link, byte count and SHA-256 |
| `stop` | `job_id` | Waits for cancellation and cleanup, preserving completed jobs |

Select a specific book before submitting. Later directory pages require the first SHA-256. Sequence numbers start at 1 and include both ends. Without a range, select the first 20 entries or fewer if the directory or configured maximum is smaller. Reuse the same `request_id` (1–128 ASCII letters, digits, underscores or hyphens) and parameters after a disconnect. A changed request returns `idempotency_conflict`. A new key with a matching digest can reuse only the same account, source, book and exact range, without refreshing the source. Only `done` with `complete` and `downloadVerified` true covers the requested range. `bookFinished: null` leaves completion of the work unknown.

A failed or refused job can arrive in HTTP 200. Check `state`, `code`, `reason` and any safe `details` for the source code, HTTP status, stage, chapter and cooldown. The service checks the directory before and after downloading and validates every chapter and TXT digest before publication. A locked chapter, unreadable body, truncation, mismatch, limit or refusal stops the job. No partial file is issued. A source refusal or throttle pauses queued and new work on that platform across accounts and restarts. A longer valid retry delay takes precedence. No automatic retry runs after cooldown or restart.

Only the gateway uses `POST /v1/novels/access` with `action` set to `check`, `grant` or `deny` and `account.id`, or `summary` without an account. Members start eligible. Denial stops their active jobs and blocks issued links while denied. All links are transferable while valid. Never log or share them. Standalone signing material lives in memory, so a restart requires fresh links. Sweeps remove expired files. `POST /v1/usage` returns `novels` rows by account, source and Beijing calendar day, counting tool calls, submitted jobs, chapters requested and delivered, TXT bytes and refusals. No credit is charged. The private SQLite version 2 adds denials and daily counters while retaining version 1 jobs. Back up the stopped store before upgrading.

| Suffix after `MUSE_DL_NOVEL_` | Default | Meaning |
|---|---|---|
| `NETWORK`, `CA_FILE` | `off`, system trust | Set `on` only with outbound approval, optionally use an absolute CA path |
| `MAX_RANGE`, `INTERVAL_MS` | 30, 1000 | Inclusive chapter cap and minimum gap between website requests |
| `USER_DAILY_CHAPTERS`, `TOTAL_DAILY_CHAPTERS` | 60, 300 | Chapter attempts per account and service, across sources |
| `MAX_ACTIVE`, `MAX_PENDING`, `MAX_PER_ACCOUNT` | 1, 64, 8 | Web mode serializes requests and bounds the queue |
| `MAX_JOBS`, `MAX_STORED_MIB`, `MAX_BOOK_MIB`, `MAX_CHAPTER_MIB` | 1000, 1024, 128, 2 | Retained jobs and storage budgets |
| `MAX_CATALOG_CHAPTERS`, `CATALOG_PAGE_SIZE` | 20000, 200 | Directory and page maxima |
| `MIN_FREE_MIB` | 256 | Free disk reserve in addition to pending work |
| `TIMEOUT_SEC`, `SEARCH_TIMEOUT_SEC`, `REQUEST_TIMEOUT_SEC` | 1800, 45, 30 | Operation, search and subprocess deadlines |
| `REFUSAL_MINUTES` | 30 | Persistent refusal cooldown |
| `RETAIN_DAYS`, `LINK_TTL_SEC`, `MAX_LINK_TTL_SEC` | 7, 300, 3600 | File and link lifetimes, capped by file expiry |

### Combined deployment

The default `MUSE_DL_MODE=combined` keeps Hongguo enabled. Its optional offline novel reader uses `MUSE_DL_NOVEL_ENGINE_DIR` pointing to the bundled `novel-engine`, `MUSE_DL_NOVEL_PYTHON` and `MUSE_DL_NOVEL_APPROVED_CATALOG`. Leave them unset to disable novels. This reader accepts whole licensed Fanqie editions only, without web parameters, member controls or website access. With Hongguo TOS storage, configure `MUSE_DL_NOVEL_FILES_PORT` and `MUSE_DL_NOVEL_PUBLIC_BASE` for the separate TXT listener.

Run `node --test` in this directory for socket, job and delivery tests and `python3 -I -B novel-engine/python/test_public_reader.py` for website fixtures. The [dev test](../../deploy/dev/tests/novel-service.test.mjs) checks discovery, authorized reading, revocation and a disabled network locally. These tests use invented books.
