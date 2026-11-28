---
description: "Central download service: each platform episode is downloaded once on the server, stored in TOS, and every Muse client pulls it from there."
kind: "package-reference"
---

# Muse source downloads

English | [中文](README.zh.md)

## Summary

The service downloads each episode of a platform drama once, on the server, stores it in the private TOS bucket and hands every Muse client a time-limited link to it. Desktop Muse, cloud Muse and the console call it with the signed-in account; nobody downloads from the platform twice. It keeps no media on its own disk beyond a temporary directory that is emptied after every run, and it keeps no credentials in its records. Hongguo is the first platform. Douyin, Fanqie and Qimao follow; Lvpaopao stays on the user's own machine.

## Interface

| Route | Meaning |
| --- | --- |
| `POST /api/muse-client/source/downloads` | Ask for episodes: `platform`, `workId`, optional `episodes` (all when omitted), `quality` (`auto`, `720p`, `1080p`) and `purpose` (`transcribe`, `edit`, `view`). Finished episodes return at once with links. |
| `GET /api/muse-client/source/downloads/{id}` | One request with the state of each episode (`ready`, `queued`, `running`, `failed`, `skipped`) and a fresh link for each ready one. |
| `GET /api/muse-client/source/downloads` | The caller's requests; `scope=visible` adds the people the caller may see. |
| `GET /api/muse-client/source/status` | Availability, the caller's daily allowance and the queue. |
| `GET /api/muse-client/source/danmaku?workId=&episodes=1,2` | Danmaku of some episodes of one work, for any signed-in account: one entry per episode, `ok` with the platform's total and each entry's playback position, text, likes and +1s, or `ok: false` with the platform's code. |
| `GET` and `PUT /api/muse-client/source/settings` | Read or change settings; administrators only. |
| `GET /api/muse-client/source/summary` | Runs, failures by code and bytes for the console; administrators only. |
| `GET /api/service/source/works` and `link/{platform}/{work}/{episode}` | Which episodes of works are stored, and a fresh link for one; the service key only. |

## Rules

- **One download per episode and tier.** A request is split into episodes already stored (free), episodes another request is already bringing in (free) and new ones. The key is platform, work, episode and tier. Transcription at `auto` is the small tier: it accepts any stored copy, the smallest first, and its own downloads use the capped transcription profile. Every other request needs a full copy: `auto` accepts any copy not made with the capped profile, and `720p` and `1080p` need a full copy with a measured shortest edge of at least that many pixels. A small copy whose bytes a full download later reproduces counts as full. The engine revision is recorded but never part of the key, so an engine upgrade does not download finished work again.
- **Daily allowance.** Only new episodes count, in China Standard Time days: 200 per person by default, 2,500 for the accounts listed as Bots, with per-account overrides. Episodes over the allowance are skipped and said so in the answer.
- **Order.** Bots first, then accounts take turns, then oldest first. At most the configured number of downloads run at once, one per work, in batches of at most 20 episodes.
- **Verification before storage.** The adapter checks every reported file's size and SHA-256 again and refuses paths outside the run's directory; the runner uploads each file once without overwriting, confirms it with HeadObject and only then records it.
- **Failures.** A failed episode waits 10 minutes, 30 minutes and 2 hours before its retries, then stays failed until someone asks again. Limit-type platform answers trip a breaker that stops new runs for 15 minutes after five runs in a row.
- **Retention.** A stored episode is served for `MUSE_SOURCE_RETENTION_DAYS` (30 by default) after its upload, however often it is used; afterwards the next request downloads it again. The bucket's lifecycle rule for the prefix deletes the bytes one day later, so no link outlives its object; the service only forgets the row. Every upload's key carries its UTC day, so a download after expiry becomes a new object with its own bucket lifetime.

## Danmaku

The danmaku route reads through the Hongguo plugin's `danmaku` command, which uses the bundled openhongguo SDK anonymously; it downloads nothing and creates no files beyond the temporary directory of the read. Danmaku carry no sender, and the platform hands out only a selection of them, so an episode's answer is usually far shorter than its `total`. An episode's answer is reused for `MUSE_SOURCE_DANMAKU_CACHE_MINUTES` (360 by default); a refusal is not kept, so the next request asks again. At most `MUSE_SOURCE_DANMAKU_CONCURRENCY` (1 by default) reads run at once across the whole service, and one request covers at most `MUSE_SOURCE_DANMAKU_MAX_EPISODES` (20) episodes. A whole-read failure is `502 danmaku-unavailable` with the platform's code.

## Settings

| Setting | Default |
| --- | --- |
| `perPersonDaily`, `botDaily`, `botAccounts`, `accountDaily` | 200, 2500, none, none |
| `streams`, `batchEpisodes` | 6, 20 |
| `maxEpisodesPerRequest` | 300 |
| `breakerRuns`, `breakerMinutes`, `retryMinutes` | 5, 15, 10 30 120 |

## Records

One SQLite file holds the settings and their change log, the stored episodes (TOS key, SHA-256, size, measured dimensions, engine revision, expiry), the episodes still wanted, every request and its episodes, every run with its outcome and code, and the daily counts. Administrators and the console read it through the routes above; people read only their own requests, leads their members' (by the console's viewers file), administrators everyone's.

## Configuration

`deploy/source.example.env` lists every variable. Required: state directory, gateway origin and public host, the TOS key file and the Hongguo command. A key file or command that is missing, group-readable by others or malformed stops the service at start.

## Deploy

1. Create the user `muse-source`, `/var/lib/muse-source` (mode 0700) and `/opt/muse/source/current` with this directory, and install the pinned `@volcengine/tos-sdk` there with `pnpm install --prod --frozen-lockfile --ignore-workspace --ignore-scripts`.
2. In the Volcengine console create a sub-account whose key may only read and write the prefix `muse-source/` of the bucket, put its two lines in `/etc/muse/source-tos.env`, and add a lifecycle rule that deletes objects under that prefix one day after `MUSE_SOURCE_RETENTION_DAYS` (31 days for the default 30).
3. Provide the dsh runtime with the `hongguo` profile and a copy `hongguo-480` with `sdkMaxHeight` 480, and give the engine's native helper through `MUSE_SDK_PLAYBACK_BIN` in the child's configuration; the child runs with only `PATH`, `LANG`, `LC_ALL`, `TZ` and the variables set in the profile.
4. Copy `deploy/source.example.env` to `/etc/muse/source.env`. With `MUSE_SOURCE_TOS_*` exported from it, run `node deploy/check-tos.mjs`: it uploads one small probe object under the prefix, reads it back through a signed link and names the first step the key fails. Its probe object stays for the lifecycle rule.
5. Install `deploy/muse-source.service`, add `deploy/nginx-source.conf` to the site, reload nginx and start the unit.
6. Check `GET /healthz` on the loopback port, then `GET /api/muse-client/source/status` with a real account token from a Muse client.

## Tests

`node --test` in this directory runs everything with an in-memory bucket and scripted platform adapters; it needs no network, TOS or dsh.
