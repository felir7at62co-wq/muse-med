# Cloud Muse release from one main commit

English | [中文](README.zh.md)

Prepare, switch, verify, or roll back `muse-cloud.service` from a single commit on the local Muse `main` branch. Preparation runs beside the live service. The switch normally waits for running work to finish or pause before it restarts the service.

## Set up the release

Run the drivers on a machine that can reach the macOS Git host and the cloud server over SSH. The drivers run Git commands on the Git host. Pass the same short or full commit ID as `S` to every command. The commit must be on the Git host's local `main` unless you explicitly set `ALLOW_OFF_MAIN=1`.

| Variable | Meaning |
|---|---|
| `MUSE_RELEASE_GIT_HOST` | SSH destination of the Git host, such as `user@host` |
| `MUSE_RELEASE_GIT_REPO` | Absolute path to this repository on the Git host |
| `MUSE_RELEASE_SERVER` | SSH destination of the cloud server, as root |

Use the server's `/opt/muse/cloud/staging/queue.md` and its sibling README to record changes before a release. One owner batches the queued changes into one restart. On the server, `$OPS` refers to the root-only directory `/opt/muse/cloud/operations/release-main-<first 10 characters of S>`. Its `release.path` identifies the release directory, where `SOURCE_COMMIT` records the full commit ID.

## Prepare, switch and verify

| Step | Driver command | Expected result |
|---|---|---|
| Preflight | `./prepare.sh S --check-only`, `./switch.sh S --check-only`, `./check.sh S --check-only` | Read-only diagnostics for resources, the running unit, and the quiet-work checks. Inspect the switch output even if the command exits successfully. |
| Prepare | `./prepare.sh S` | Verified source, runtime and plugin builds, a next profile, a rehearsal, and `$OPS/prepared.json`. |
| Review | Read `$OPS/carry.txt` and `$OPS/dump/compare.txt` on the server | Review changes from the live plugins and composition before switching. Check the carried Hongguo engine hash. |
| Switch | `./switch.sh S [--wait-minutes 60]` | A restart and readiness check, followed by a paused transcription runner. |
| Check | `./check.sh S [--keep-paused]` | Confirmation of the installed release and its state, then the queue plan. The driver resumes a runner it paused unless you request otherwise. |
| Finish | `./finish.sh S`, then `./finish.sh S --apply` | Review the plan before moving shipped entries. Applying the plan requires `$OPS/checked.ok`. |

[Prepare](prepare.sh) transfers a Git archive and verifies checksums before building on the server. Its default transfer path uses a temporary HTTP server on the Git host's tailnet. With a slow Git host to server link, use `--relay` to stream the archive through the driver machine or `--delta=B` to send changes from an already prepared release. The delta recipient must match the Git host's complete tree manifest. The server records completed stages under `$OPS/stages` and skips them on retry. If a prior stage's inputs changed, inspect its output and receipt before rerunning that stage.

Prepare builds the locked workspace and plugin archives, stages a separate `muse-cloud-next` profile, checks its links, and compares its resolved config with the current profile. To queue a config change, place the full candidate in `/opt/muse/cloud/staging/next/cloud.patch.yml` before running prepare. Prepare prints the difference. Without that file, it carries the live config. A plugin whose operator updates it in the live profile stays as it is with `--carry-live=<plugin>`, which copies the live folder instead of installing the build. If the live copy of such a plugin differs from the build, prepare stops unless the release carries it or names it with `--replace-live=<plugin>`. The rehearsal uses a disposable home and a private loopback listener. It checks composition, client assets, and the Bot state endpoint in isolation. Live Bot schedules, production account access, and Feishu delivery are outside the rehearsal.

[Switch](switch.sh) runs in a transient systemd unit under the deployment lock. It checks the staged config, profile, and live drop-in against the prepare receipt. It also stops when the live profile has changed since prepare, when a plugin change is staged there, or when another operation under `/opt/muse/cloud/operations` is waiting: its `activate*.sh` has no `activated.ok`, `rolled-back.ok`, or `abandoned.ok` beside it. The same checks run again just before the stop. Ask the owner of that work before removing what stopped the release. The quiet-work checks cover runner batch state, sessions, pending inbox or queued work, terminals, schedules, and Bot work. Inspect the full status before using `--allow-desk-turns`, which permits recognized transcription desk turns, or `--restart-busy`, which records active work and proceeds without waiting.

Once ready to stop, the switch records `before.json`, stops the service, and makes a root-only state backup. It copies the current profile's owner layer into the next profile so model selections written since preparation carry forward. Then it swaps profiles, installs the release drop-in and staged cloud config, and waits for the new PID and built client. An operator who intends to retire the station webhook can create `$OPS/retire-station-events` before switching. The switch backs up the active webhook drop-in and disables its secret-file setting. Rollback restores the prior drop-ins. A failure after the stop triggers rollback unless `--no-auto-rollback` is set.

[Check](check.sh) compares the served Bot client with the build, the Bot and session inventories with `before.json`, and Feishu readiness and bindings with their saved state. It checks the active service release and configuration and observes the new PID and restart count for five minutes by default. It writes `after.json` and marks a successful check with `checked.ok`. The driver pipes the one-time login link into `~/Muse云端登录链接.txt` on the Git host with mode `0600`. A read-only `--check-only` run prints current diagnostics without sending the link or restoring the runner pause. `--accept-feishu-additions` accepts new Feishu chat bindings, for example Bots the release made for chats, once the owner has agreed: every binding that existed before the switch must be unchanged, taken from `before.json` or, for a release older than the flag, from `$OPS/feishu-before.json`, which `gate.py bindings-from-state <state.json>` builds from the saved state. Without the flag the bindings must be identical.

[Finish](finish.sh) uses the queue entry's first commit ID to decide whether a queued item shipped in `S`. It keeps entries assigned to other services and moves already applied entries as records. For entries that landed under a different commit or were superseded, review the current queue and use `--ship "<header substring>"` or `--keep "<header substring>"` as needed. Applying the plan checks the queue's hash, saves its previous version, and creates the shipped receipt in `staging/shipped/`.

## Hongguo downloads on the cloud

The cloud caps Hongguo SDK playback at 480p and uses a Linux SDK playback helper. The plugin archive carries neither: desktop keeps no height cap and has no Linux helper. Both are cloud settings that prepare carries from the live service.

Keep this row in `cloud.patch.yml`. A patch row replaces the plugin's whole config, so the row restates the plugin's own settings from `third_party/plugins/muse-hongguo-download/cordis.patch.yml`; update it when those change.

```yaml
- id: muse-hongguo-download
  config:
    quality: auto
    ffprobeExecutable: !!js process.env.DSH_FFPROBE_PATH || process.env.FFPROBE_PATH || ''
    ffmpegExecutable: !!js process.env.DSH_FFMPEG_PATH || process.env.FFMPEG_PATH || ''
    sdkMaxHeight: 480
```

The helper is `hongguo-sdk-playback`, a 37 MB x86-64 Linux executable with SHA-256 `9910c5be71740e6ad1d6e9aed28b6e278dd2bf56c25f78fb539689f0878c23ef`. Keep it outside the profile, readable and executable by `muse-cloud`, and name it in the release drop-in with `Environment=MUSE_SDK_PLAYBACK_BIN=<absolute path>`. Prepare builds the next drop-in from the live one, so the line stays across releases. The plugin starts the helper only through the managed `subprocess` service, which passes no credentials.

Before a release installs the built plugin instead of `--carry-live=muse-hongguo-download`, check that `cloud.patch.yml.next` has the row and the drop-in names the helper.

## Standing settings

Three drop-ins beside the release drop-in hold settings the owner chose for this host. Releases never write them, so a rebuilt host needs them installed again before its first release; prepare and check stop when the first is missing.

| Drop-in | Setting | Why |
|---|---|---|
| `machine-ssh.conf` | `Environment=MUSE_MACHINE_SSH_HOSTS=1` | The machine probe lists the SSH host aliases of this host, which the Bots use to reach the owner's Mac (owner, 2026-11-28). |
| `video-slots.conf` | `Environment=MUSE_VIDEO_SLOTS=8` | Eight concurrent video inspections for the transcription Bots; without it the count follows the host's CPU threads. |
| `video-prep.conf` | `Environment=MUSE_VIDEO_PREP_DIR=/opt/muse/cloud/state/video-prep` and `ReadWritePaths=/opt/muse/cloud/state/video-prep` | Where the short-drama presets keep video preprocessing: OCR prepared ahead of the episodes a transcription Bot will read, at most 8 GiB (`prepMaxBytes`) and paused below 10 GiB free (`prepMinFreeBytes`) (owner's choice). Create the directory for `muse-cloud` before the release that installs the drop-in. Without it the presets keep it under the product home; an empty value turns preprocessing off. Rehearsals use a throwaway directory instead. The unit runs with `ProtectSystem=strict`, so the drop-in also names the directory in `ReadWritePaths`: without it the video inspection plugin cannot write there, refuses to start, and no Bot Session resumes. Prepare and check stop when the unit cannot write the folder. |

## Keep the service up between releases

[`health/install.sh`](health/install.sh), run once as root, makes `muse-cloud.service` start at boot and installs a one-minute timer that runs [`health/health.py`](health/health.py). The check probes the web entrance on the tailnet address; any HTTP status counts as an answer, a redirect is not followed, and a Muse busy with Bot work is never stuck. Stuck means a unit that is `active` but gave no answer five runs in a row, or a unit that is `failed`. A unit that is `inactive` is left alone, because someone stopped it (a release between its stop and its start, or an operator), and a unit that is starting or stopping is waited for. Without the probe address on this machine, for example while the tailnet is down, nothing is counted. When the unit is stuck, the check takes the deploy lock without waiting, so a release is never overtaken, and restarts the service at most once an hour; after two restarts that did not help in a row it only records. The restart is written to the state before it is made, so a hung restart is not repeated next minute. Before a restart, the ids of the sessions in flight, read as the Muse user, go into the record. The check reads no secret and sends nothing: `alerts.jsonl` in `/var/log/muse-cloud-health/` holds one JSON line for each of `probe-failing`, `stuck`, `restarted`, `restart-failed`, `restart-skipped`, `recovered`, `gave-up`, `deploy-running`, `unit-inactive`, `address-missing` and `diagnostic-report`, for the patrol to read and report. `install.sh --remove` removes the timer.

On the second silent run in a row, once per incident, the check asks the stuck Muse for Node's diagnostic report with `kill -USR2`, so the cause of a stall can be read afterwards; the restart still waits for the fifth run. The report holds the JavaScript and native stacks, the libuv handles (sockets with their addresses, watched paths: is the listener still there?), heap and CPU use, loaded libraries, limits and the command line. The signal is sent only when `/proc/<pid>/cmdline` shows both `--report-on-signal` and `--report-exclude-env`: without the first, SIGUSR2 would end Node; without the second, the report would copy every environment variable, keys included, to disk. [`server/dropin.py`](server/dropin.py) writes these flags into each release's drop-in, with `--report-signal=SIGUSR2`, `--report-exclude-network` and `--report-directory=/var/log/muse-cloud/node-reports`, keeping flags the live drop-in already has, and stops a release whose command line carries a key-shaped argument, since the report records it. The switch keeps that directory owned by the service user with mode 0700, and the check keeps only the newest five `report.*.json` there, fatal-error reports included. The `diagnostic-report` record names the pid and whether the signal was sent, and why not. Preparation rejects an existing report signal other than SIGUSR2 and places the report options before Node's option terminator.

Plugin logs (`ctx.logger`) reach the journal too: `dropin.py` sets `MUSE_JOURNAL_LOG=info` in each release's drop-in unless a level is already set, which mounts the journal exporter from [`apps/desktop-host/src/journal-log.ts`](../../apps/desktop-host/src/journal-log.ts). Every message is one line on stdout, with a syslog priority journald reads, so `journalctl -u muse-cloud -p warning` shows warnings and errors only. Key-shaped text (provider keys, bearer tokens, JWTs, private keys, `key=`/`token=`/`password=` values, credentials in URLs) is masked before the line is written, newlines are flattened, and lines are cut at 4000 characters. Set `MUSE_JOURNAL_LOG` to `warn` or `error` in the drop-in for fewer lines.

## Raw videos in TOS

[`media-tos/raw_to_tos.py`](media-tos/raw_to_tos.py) moves the media of delivered transcription dramas into the TOS bucket `muse` and deletes the server copy once the stored object matches its size and MD5 (ETag). It runs as root under Jingliu's runtime and service env, signs requests with Jingliu's `app.storage.presign`, and never reads or prints a credential or a signed URL. The hourly `muse-raw-to-tos.timer` (at minute 17) runs `auto`: `move`, then `media`, then `index`. The raw videos in `转写生产/<剧名>-<work_id>/原片/` move when `剧本库/<剧名>` holds at least as many `第N集.md` files as `原片/` holds `.mp4` files, the title does not appear in `转写监督/SKIP_SERIES-排除剧.md`, and in the last two hours no session of that drama wrote and no episode of it was fetched back. The other images, audio and video of a moved drama, including its copies under `补片` and `剧源备料`, follow with `media`. An existing object with other bytes stops that drama, and nothing of it is deleted.

Each drama records what moved in `原片-已移到TOS.json` (drama, work_id, `bucket_prefix`, `moved_at`, and per file its name, key, size, MD5, SHA-256 and mtime) and in `媒体-已移到TOS.json`. A run merges into the existing manifest: it keeps earlier entries and the drama's key prefix, and takes a moved episode out of `missing_before_move`, which lists episodes deleted before the move that were never in TOS. `index` writes `转写生产/原片-TOS索引.json` (mode 0644) from these manifests without a network call: per drama its folder, prefix, each episode's key, size and SHA-256, and the missing episodes.

A Bot looks up and fetches episodes with `/var/lib/muse-cloud/workspace/tools/media_restore.py`, which runs as `muse-cloud` without credentials:

```sh
python3 media_restore.py where <folder | work_id | title> [--episodes 1,2,5-8]
python3 media_restore.py request <drama> --episodes 48,50 --why "<reason>" [--by "<Bot name>"] [--wait 600]
python3 media_restore.py status <id>
```

`where` reports per episode whether it is in `原片/`, in TOS (key and SHA-256), deleted before the move (download it again from Hongguo), or unknown. `request` refuses episodes that are not in TOS, writes one request file in `.media-restore/incoming/`, renames it into `.media-restore/requests/`, and prints its id; with `--wait` it prints each episode's result. It exits 1 when an episode failed, 2 on invalid input, and 3 when the wait ran out.

`muse-media-restore.path` starts `muse-media-restore.service` while `requests/` is not empty; it runs `raw_to_tos.py serve` as root under the same lock as the hourly move, answers requests until the queue is empty, removes any other entry from `requests/` at once (a non-empty directory moves to the root-only `.media-restore/junk/`) so that a leftover entry cannot restart the service until systemd stops it, and treats every request as untrusted. A request file must be a regular file of at most 16 KB. Its drama folder must be the exact name of an existing plain directory under `转写生产`, with at most 200 episodes numbered 1 to 9999 and a reason of at most 500 characters. Serve opens every directory from the workspace root without following symlinks and fetches only the drama's own raw video keys recorded in its manifest. Each file is written to a new temp file in `原片/`, checked against the recorded size, MD5 and SHA-256, given to the folder owner with mode 0640 and its recorded mtime, and renamed into place; a mismatch deletes the temp file. Serve deletes nothing in TOS. Each episode ends as `restored`, `already_local`, `not_in_tos`, `unknown` or `failed`, and an invalid request ends as `rejected` with the reason. The result goes to `.media-restore/done/<id>.json`, one line goes to `.media-restore/restore-log.jsonl` and to the drama's `原片-取回记录.jsonl`, and the request file is removed, also when serving it failed.

Restored copies are temporary. Two hours after the last session write and the last fetch in that drama, the hourly `auto` finds the files already in TOS and deletes the local copies again without uploading them.

The logs are `/var/log/muse-raw-to-tos.log` and `/var/log/muse-media-restore.log`. [`media-tos/install.sh`](media-tos/install.sh), run as root, installs both scripts, the request folders and the units, and enables the timer and the path unit. `systemctl disable --now muse-media-restore.path` stops serving requests, and `systemctl disable --now muse-raw-to-tos.timer` stops the hourly move. `install.sh --remove` removes both units and both scripts and keeps the manifests, the index and the logs.

## Transcription scoring for the learning loop

[`learning/transcript_score.py`](learning/transcript_score.py) compares a transcription with the original script line by line without calling a model. It reads dialogue lines (`speaker (note): line`) from both sides, aligns the whole drama as one sequence because the original may split episodes differently from the finished video, and cuts the result back into the transcription's episodes. A pair may be one line against one, or one line against two consecutive lines on the other side. Each original line ends as matched, differing, missing or extra; original lines before or after the transcription's range are not counted unless `--full` says the transcription covers the whole drama. Per episode and in total it reports the dialogue match rate (the share of the original's dialogue characters that match), the speaker rate (matched lines with the same speaker name) and the person rate (the same after the drama-wide most frequent name mapping). An original with fewer than three dialogue lines per episode is refused as prose.

```sh
python3 transcript_score.py score <original> <transcription> [--episodes 1-20] [--full] [--aliases 人物表.json] [--json]
python3 transcript_score.py diff <original> <transcription> [--asr 转写生产/<drama>/transcript/raw] [--out file.md]
python3 transcript_score.py request <folder> --shell <id> [--production] [--episodes 1-20] [--full] [--by "<Bot name>"] [--wait 120]
python3 transcript_score.py status <id>
```

`score` prints numbers only and never a line, name or phrase of either side. `diff` prints both texts side by side for a learning drama whose original has been released; given the ASR segments, it adds the video time of each unmatched line and a guess for the reviewer to check against the video (missed by the transcription, cut from the video, added in the shoot). Both take a folder of `第N集.md` files or one file with `第N集` headings.

Bots cannot read the held originals in `/var/lib/muse-shell-import`. A Bot runs `request` from `/var/lib/muse-cloud/workspace/tools/transcript_score.py` for `剧本库/<folder>`, or for `转写生产/<folder>/episodes` with `--production`; it writes one request file in `.learning-score/incoming/`, renames it into `.learning-score/requests/` and prints the id, and with `--wait` the numbers. `muse-learning-score.path` starts `muse-learning-score.service` while `requests/` is not empty; it runs `serve` as root without network access, answers requests until the queue is empty, removes any other entry from `requests/` at once (a non-empty directory moves to the root-only `.learning-score/junk/`) so that a leftover entry cannot restart the service until systemd stops it, and treats each request as untrusted: a regular file of at most 16 KB whose id matches its file name, a numeric original id, a folder name without `/` or a leading dot, and every directory opened from its root without following symlinks. Each original is scored at most four times per UTC day, enough for two skill versions twice each on an exam day, so nobody can tune a transcription against the exam's numbers; the service passes the cap as `serve --scores-per-day ${SCORES_PER_DAY}`, and a drop-in that sets `Environment=SCORES_PER_DAY=<n>` changes it. The result, numbers and a reason but no text, goes to `.learning-score/done/<id>.json`; the request log and the daily counts stay in the root-only `/var/lib/muse-learning-score`.

The log is `/var/log/muse-learning-score.log`. [`learning/install.sh`](learning/install.sh), run as root, installs the script into `/opt/muse/learning-score` and the workspace tools, creates the folders, enables the path unit, and prints the row for the table in `tools/MANIFEST.md`. `install.sh --remove` removes the units and the scripts and keeps the results, the log and the counts.

[`learning/kb_exam_check.py`](learning/kb_exam_check.py) reports knowledge-base content about held-out exam dramas and changes nothing. Run as root, it reads the exam list `/var/lib/muse-exam/exam-list.json` and the held originals, and scans the working tree of `知识库/` (drafts included) and what commits added since yesterday, or the whole history with `--history`, for an exam drama's name, its 剧壳 id next to 剧壳 or on a `shells` line, its hongguo id, or a run of at least 80 folded characters shared with its original. Standard output gives only counts per exam slot, so it can go into the morning report; the details go to the root-only `/var/lib/muse-exam/kb-check/<date>.txt`. git runs as the knowledge base's owner. A leaked exam is replaced, not scrubbed from git history.

## Roll back and clean up

Run [`./rollback.sh S --check-only`](rollback.sh) to review the rollback plan. Run `./rollback.sh S` after a failed post-switch check. It restores the previous profile, release drop-ins and cloud config, carries back current owner settings, and confirms that the previous client is served. It lifts only the transcription pause set by this release. Use `--restore-state` only to recover from state damage. Restoring the backup replaces Bot and session changes made since the switch.

If the rollback script cannot run, read `$OPS/prepared.json`, `$OPS/before.json`, and the rollback log before making manual changes.

1. Stop `muse-cloud.service`. Preserve the current owner layer under `profiles/muse-cloud/cordis.patch.yml` if the next profile had gone live.
2. When a profile swap occurred, move the failed profile aside and restore `profiles/muse-cloud.before-<first 10 characters of S>` to `profiles/muse-cloud`. Copy the preserved owner layer back into the restored profile.
3. Remove the installed release drop-in only if it matches this operation's staged file. Restore the previous release drop-in, this operation's saved station webhook drop-in if present, and `$OPS/backup/cloud.patch.yml.before`. Remove `station-events-retired.conf` only if `$OPS/station-events-retired.created` records that this release created it.
4. Reload systemd and verify `ExecStart` points to the previous release. Start the unit, then compare the served client with the hash in `before.json`.
5. Set `"paused": false` in the runner's `control.json` only if `$OPS/runner-pause.json` records `"wePaused": true`. The batch runner was retired on 2026-11-23: when `muse-agent-production.service` is not found, the record says `"retired": true` and `control.json` stays as it is.

Keep rollback profiles and backups during the recovery window. The state archive contains secret files. Retain older releases while a running or preview unit still references them.
