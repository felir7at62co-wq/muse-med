---
description: "Server-side Hongguo download service: find a drama by name, download it once for everyone, and hand out time-limited links."
kind: "package-reference"
---

# Muse download

English | [中文](README.zh.md)

## Summary

The Muse download service downloads Hongguo short dramas on the server. A caller gives a drama name, a Hongguo series ID or a series page link; the service finds the drama, downloads the episodes through one gate for the whole server, stores each episode once, and answers with time-limited links. It is its own process with its own SQLite file. It does not sign anyone in: the gateway's MCP door and the console reach it over a Unix socket and say which account a request is for.

The download engine is the `muse-hongguo-download` plugin, loaded unchanged from a directory. The service does not log in to Hongguo, uses nobody's account or cookie, does not bypass unlocking or payment, and does not change address or use a proxy when Hongguo refuses.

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
