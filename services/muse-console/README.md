---
description: "Deploy and verify the Muse web console: usage and quotas per person, server status, scripts, data rankings, skills and feedback, with per-role visibility and a read-only interface for agents."
kind: "package-reference"
---

# Muse console

English | [中文](README.zh.md)

## Summary

The Muse console is a separately deployed web service at `/console` on the Muse site. It is where usage is watched and managed; work itself stays in the Muse client. Everyone signed in to Muse can open it and sees what their role allows. It keeps its own copy of the gateway's request records, so pages never query the gateway's usage store. It holds no gateway credential, no provider key and no conversation content.

## Pages

- **Usage** (`/console/usage`): today, 7 days, this month or last month. Chat is not charged and has no limit, so it is shown in tokens (input, output and the cached share); money is paid generation only (images; video, upscale and erase). A money chart and a token chart per day; ranking by person and by model. Members land on their own page (`/console/usage/person`).
- **Generation records** (`/console/records`): one row per model request with its tokens (no money), with filters and CSV export of up to 10,000 rows. Cells that start like a spreadsheet formula are prefixed with `'`.
- **Usage management** (`/console/quota`): one monthly generation quota in yuan per person for images, video, upscale and erase (chat never counts; empty means no limit, 0 means any spend reaches it), department defaults, which departments each lead sees, queued reminders and the change record.
- **Script library** (`/console/scripts`): scripts with episode progress, characters, characters per minute (under 450 is flagged), versions and download; each episode opens in place to read. Filters: 全部, 我的 (what the viewer made or saved a version of), 定稿, 转写中, 改编中 (a 换梗, 改编 or 精修 not yet final) and 待查. Whoever made a script or saved a version of it, a lead who sees its maker, and the owner and full administrators change it on the web: 「改这一集」 saves the episode as the next version (each version lists the episodes it changed; a save over a version that moved on shows the form again with the typed text), and 「定稿」 marks it final. The script page links the script it was made from and the scripts made from it.
- **Projects** (`/console/projects`, `/console/project?p=<name>`): one project per drama title Muse records with its generation jobs. The list shows the stage (剧本 while its script is not final, 资产 once an asset image exists, 出片 once a video does; 交付 waits for a mark), members, episodes with videos and money. A project's 总览 shows its script, people, pictures by purpose (资产, 镜头, 海报), each episode's videos, the latest records and money per person. A member sees the projects they worked on, a lead the projects their members worked on, the owner and full administrators all of them plus what was made without a project; money is shown only for the people the viewer sees.
- **Asset library** (`/console/assets`, `/console/assets?p=<name>`): every project with asset images, and one project's assets, each opening in place with who made it, when, the model, the money and the prompt. Pictures are links the gateway signs for the viewer's own sign-in; one the viewer may not open is an empty frame. 人物参考 waits for read access to the reference store.
- **Data board** (`/console/data`), **Skills market** (`/console/skills`), **Feedback** (`/console/feedback`): read from the data station, the market and the gateway with the viewer's own sign-in. Feedback details show the attachment count. Managers can change feedback status and reply.
- **Connectors** (`/console/connectors`, on when `MUSE_CONSOLE_CONNECTORS` is true, with the gateway release that keeps connector tokens): one card for each connector the gateway keeps (消耗 and 剧壳 from r41; 剧变 later) with a write-only token box, 「测试连接」 and 「删除」. The token goes to the gateway with the viewer's own sign-in and is never stored, logged or shown by the console. `?c=<id>` marks the card the desktop opened. **记录** lists the calls the gateway made with the tokens, by the same rule as usage: the owner and the full administrators see everyone's, a lead also sees their members', everyone else only their own.
- **Server status** (`/console/server`): problems first, then services, gateway memory, error rates, upstream 402/429, disk and inodes, central Muse health events, transcription output, sign-in and certificate expiry, and the age of the two files the gateway reads. Display only; it sends no alerts.
- **My computers** (`/console/computers`, every role): the computers this account is signed in on and connected now, the cloud Muse first, each with 「进入」 to operate it remotely (the gateway's `/desktop/<id>/`). Read from the gateway with the viewer's own sign-in; it is the only way into a computer, and no other console page asks for one.

The sidebar stays in the window as the page scrolls, with the signed-in person at its foot; only the menu scrolls when the window is short. People appear by full name with their department path in small text under it, the shared 「企业（根部门）」 left out and the whole path shown on hover; the JSON answers keep the full path.

## Roles

- The owner and the full administrators listed in the roles file see everything and manage quotas, leads and feedback. Only the owner changes that file.
- A lead sees the members of the departments assigned to them on the quota page and, once the gateway's organization view carries `managerAccountId`, everyone below them in that tree.
- Everyone else sees their own usage, records and generation jobs, plus the shared script, data, skills and feedback pages. When `MUSE_CONSOLE_SCRIPTS_DEPARTMENTS` names Feishu departments (ids or names), the script library and its answers are only for people in those departments or below them, plus the owner and the full administrators.

Every form post needs the site's own `Origin`, a token bound to the viewer's session, and a body under 16 KB. Every change is recorded with who made it.

## Muse interface

A person's Muse or another agent reads the same data as JSON under `/console/api/`: `usage`, `person`, `records`, `generations`, `quota`, `people`, `systems`, `scripts`, `script` and `connector-calls`. Each request carries that person's account token in `x-muse-account-token` and gets exactly what the person would see in the browser. Cookies are ignored, requests with an `Origin` are refused, and each account gets 60 requests per minute. Nothing in this interface changes data except `POST /console/api/scripts`, where Muse hands in a script (JSON: `title`, `kind` transcribe|swap|adapt|refine|original, optional `drama` {title, platform, workId}, `parent` {scriptId, version}, `scriptId` to add a version, `scope` whole|episodes, `bot`, `episodes`); it adds a script or a version and records where it came from (who, which group, the drama, the parent, inferred from `drama.workId` when not given), never deletes. `scripts` takes `status` (final, transcribing, adapting, checking, missing) and `mine=1`; each row carries its `state`. `script` returns at most 20 episodes per request, and each version the episodes it changed.

`generations` follows the contract agreed with the generative cards (`state`, `kind`, `from`, `to`, `cursor`, `q`, `who`, `project`, `limit` 1–50). `who` defaults to the viewer and is checked against the viewer's role. Windows over 31 days are cut to 31 days and the answer's `window` says so. A filtered request scans at most 2,000 rows, so a short page with `next` means more may follow. A cursor reused with other filters returns 400 `cursor_mismatch`. Costs are `estimated` until reconciled; unpriced jobs have `fen: null`. Outputs are references only; links are signed by the gateway.

## Gateway files

The console writes two small files atomically for the gateway:

- **Stop list** (`MUSE_CONSOLE_STOP_LIST_FILE`): people whose quota is used up this month, rewritten every minute. It lists nobody while `MUSE_CONSOLE_QUOTA_ENFORCED` is false, so the gateway stops no one while the reminders say they only remind; set it to true together with the gateway release that enforces the list. With enforcement on, the file also carries `quotas`: everyone with a quota this month, stopped or not, with quota and spend in fen, so the gateway can tell a person how much is left. Each entry carries `reason`, the sentence the gateway shows the person as it is (for example 这个月的生成额度用完了，生图、生视频先停，聊天照常；找组长 X 加; X is the person's direct manager when that manager is one of their leads, otherwise their first lead), plus `kind` and `lead_name` for clients. Accounts the gateway would refuse are left out and logged once as `quota_accounts_skipped`. The gateway refuses their generation submits (image, video, upscale and erase) with 402 `quota_exhausted`, never checks the list for chat, and lets everyone through when the file is more than 10 minutes old.
- **Viewers file** (`MUSE_CONSOLE_VIEWERS_FILE`): `{version, generated_at, all, sees}`, rewritten after every role or organization change and at least every 10 minutes. The gateway uses it for generation lookups and media links and falls back to "own only" when it is more than 60 minutes old.

Reminders at 80 %, 95 % and 100 % of a quota, and the owner's reminder for more than ¥4,000 a day without an approval card, are queued in the state database. They are not sent until a Feishu outlet is connected.

## Data

`export.mjs` runs as the gateway user from a one-minute timer. It copies request metadata from the gateway's `requests.sqlite`, re-reading the last 30 minutes, keeps a per-day table and 120 days. With `--gen-source` it also copies the gateway's generation jobs by `updated_at`, re-reading 2 extra minutes and overwriting by job id; with `--calls-source` it copies the gateway's connector calls by `at` the same way, and with `--spend-source` the gateway's per-drama cumulative spend (replaced whole when the gateway fetched again); every ten minutes each script's original drama takes its spend from that copy. Generation jobs carry the gateway's own cost; unpriced jobs are counted apart, never as zero. Chat requests keep their token counts; the price table is no longer used for anything shown.

The organization copy (names, departments, manager links) is refreshed from the gateway at most every 5 minutes while an administrator uses the console and kept in `MUSE_CONSOLE_ORGANIZATION_FILE`. Scripts are mirrored every 10 minutes from `MUSE_CONSOLE_SCRIPTS_ROOT/<title>/` (`第N集.md` padded to three digits or not, plus `说明.json`, or the cloud Muse's `README.md` when there is no `说明.json`, see `scripts.mjs`) into the state database, adding a version only when the content changed. Episodes changed in the console since the last folder copy keep their console text when the folder changes, and a 定稿 made on the web stays final whatever the folder's description says. A folder described only by `README.md` is a delivered copy and counts as final. With `MUSE_CONSOLE_SHELL_IMPORT_ROOT`, the 剧壳 import folder the gateway writes is mirrored the same way: each folder is an official script keyed by the `shellId` of its `说明.json` (fields in `parseShellInfo`), episode files up to 2 MB. Official scripts come first in the library; a transcription of the same drama (same name once marks, punctuation and spaces are dropped, or the same work id) leaves the list and is shown on the official script's page as 转写版. `workshop-import.mjs` imports the old Script Workshop's finalized scripts once from NDJSON exports of its two script tables and refuses to write on any checksum mismatch.

Server status reads the read-only patrol door's socket: the overview when the page opens (cached 30 seconds), and per-hour log counts collected in the background every 10 minutes, one unit at a time.

## Configuration

`deploy/console.example.env` lists every variable. Required: port, gateway origin (plain loopback HTTP), public site origin, export database, state database, organization file, price table, services file and roles file (`deploy/roles.example.json`). Optional, each turning its page or job on: stop list, viewers file, patrol socket, scripts root, data station origin (the public site origin, so nginx adds the station's key), market catalog origin, and `MUSE_CONSOLE_QUOTA_ENFORCED=true` once the gateway enforces the stop list. Invalid configuration stops the process at startup.

## Deployment

1. Create `/var/lib/muse-console/state` (0700, `muse-console`), `/var/lib/muse-console/quota` and `/var/lib/muse-console/access` (2750, `muse-console:muse-gateway`, setgid so new files keep the gateway's group). Keep the existing export directory.
2. Install the new environment file, the roles file under `/etc/muse-console/` (0640 `root:muse-console`) and the updated units. The console needs read access to the scripts root and to the patrol door's socket (socket group `muse-console`). The cloud Muse keeps its workspace private, so `muse-console-scripts-copy.timer` copies its delivered scripts every 5 minutes into `/var/lib/muse-console/scripts` (group `muse-console`, read-only for the console); point `MUSE_CONSOLE_SCRIPTS_ROOT` there. Feedback changes and the skills review list are decided by the gateway's own administrator flag, so the full administrators must also be gateway administrators. When the data station is read through the site, check that nginx adds the station's key only for signed-in requests the station itself accepts, never for anonymous `/data/` callers.
3. Restart `muse-console.service`; the gateway is not touched. Verify `/console/healthz`, an anonymous 401, a member's own page, an administrator's usage, quota and server pages, and that both gateway files appear.

Rollback restores the previous release and environment file; the state database stays and is ignored by the old release.

## Tests

Run `node --test` in this directory with Node 22.12 or later.
