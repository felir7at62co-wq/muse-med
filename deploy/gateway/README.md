# Account gateway release from one main commit

English | [中文](README.zh.md)

One release of the account and model gateway (`muse-minimal-accounts.service` on the cloud server) from one Muse `main` commit S. The release replaces two directories of the running release with S's [`services/muse-accounts`](../../services/muse-accounts/README.md) and `integrations/localminidrama`; everything else is carried from the running release.

Run the drivers from any machine that reaches both the git machine and the server over SSH. Git runs only on the git machine. Every driver takes S as a short or full sha and refuses a commit that is not local `main` or an ancestor of it; set `ALLOW_OFF_MAIN=1` to override.

| Variable | Meaning |
|---|---|
| `MUSE_RELEASE_GIT_HOST` | SSH destination of the git machine, e.g. `user@host` |
| `MUSE_RELEASE_GIT_REPO` | Path of this repository on the git machine |
| `MUSE_RELEASE_SERVER` | SSH destination of the cloud server, as root |
| `MUSE_GATEWAY_RELEASES` | Optional; release root on the server, default `/opt/muse/platform/releases` |
| `MUSE_GATEWAY_OPS` | Optional; operations root on the server, default `/opt/muse/platform/operations` |
| `NPM_CONFIG_REGISTRY` | Optional; npm registry for `npm ci` on the server |

`$OPS` = `<operations root>/gateway-main-<S short>` (root only). It holds the server scripts, logs, `prepared.json`, `diff.txt`, the saved drop-in and `activation.json`.

## Steps

| Step | Command | Service |
|---|---|---|
| 0 | `./prepare.sh S --check-only` | untouched (read-only) |
| 1 | `./prepare.sh S [--from=<release name>]` | untouched |
| 2 | Read `$OPS/diff.txt` on the server: only the files S should change may appear | untouched |
| 3 | `./switch.sh S check` | untouched (read-only) |
| 4 | `./switch.sh S activate` at a quiet time, after telling the cloud transcription owner | stopped and started once, normally under 15 s |
| on failure | `./switch.sh S rollback` | stopped and started once |

One gateway restart affects every Muse user: batch changes into one release and restart once. Log each round in the server's gateway change queue (`<operations root>/gateway-queue.md`).

## What each script does and touches

- **prepare.sh** resolves S, streams `git archive S services/muse-accounts integrations/localminidrama` through the driver machine and checks its sha256 on both ends, then runs `server/prepare-server.sh` as the transient unit `muse-gateway-prepare-<short>`:
  1. The base is the release the unit runs (from its `WorkingDirectory`), or `--from`.
  2. `cp -a` of the base to `<release root>/<CST date>-main-<short>.partial`. This carries the shared `gateway/services/node_modules`, `gateway/deployment` and `gateway/third_party` links, `studio/`, `runtime/` and the private studio configuration, none of which is built from this repository yet.
  3. `gateway/services/muse-accounts` and `gateway/integrations/localminidrama` are replaced by the archive, then `npm ci --omit=dev --ignore-scripts` installs the gateway's locked dependencies.
  4. `node --check` on every `.mjs`, `.js` and `.cjs` file of the two directories.
  5. `diff.txt`: changed, added and removed files against the base, by sha256, without `node_modules`.
  6. The directory is renamed without `.partial`, `SOURCE_COMMIT` holds S, and `prepared.json` records the release, the base and the live release.
  - It never touches the unit, its drop-ins, configuration under `/etc` or `/var/lib`, or another release.
- **switch.sh** copies the server scripts into `$OPS` and runs `server/switch.py`; `activate` and `rollback` run as transient units, so a dropped SSH session cannot cut them in half.
  - `check` and `activate` refuse unless the unit still runs the live release that prepare recorded. The effective drop-in is the last one in name order that sets `ExecStart`; it must also set `WorkingDirectory` and name the live release path at least twice.
  - `activate` saves that drop-in, replaces the live release path with the prepared one, runs `daemon-reload` and `systemctl restart --no-block`, kills a previous main process that has not stopped after 25 s, and waits up to 150 s until the new main process runs from the new release and `GET /login` returns 200 on the unit's `MUSE_PORT` with the host of its `MUSE_PUBLIC_ORIGIN`. On failure it restores the drop-in and restarts the previous release. It writes `activation.json`.
  - `rollback` restores the saved drop-in and restarts the previous release, with the same health check.
  - The model directory (`MUSE_MODEL_CONFIG`), environment files and keys are not part of a release; change them as separate, logged steps.

## Configuration a release may need

Most new gateway features stay off until configured, but some are on by default (the quota stop list check, supplier balance refusals as 503, the connection retry and address cache, and the generation database created at start); the [production source table](../../services/muse-accounts/README.md#production-source) lists every setting and its default. Before `activate`, compare the unit's environment files with the settings S's gateway refuses at startup: since supplier-direct access was removed, any `MUSE_DESKTOP_MODEL_TRANSPORT` other than `relay` and the retired `MUSE_ZHIPU_DIRECT_*` and `MUSE_USAGE_RATE_PER_MINUTE` variables stop startup, and `switch.py` then rolls back automatically. Feishu department lookup at sign-in is on unless the Feishu login configuration sets `organizationSync` to `false`; before the first release with it, confirm that the Feishu application has the three user-identity contact permissions enabled and published, or set `false`, or set `MUSE_FEISHU_ORGANIZATION_SYNC=off` in the unit. Change environment and configuration files in the same restart as the release, and log the change.

## 剧壳 import timer

The 剧壳 import ([`shell-import.mjs`](../../services/muse-accounts/README.md)) runs from its own copy of `services/muse-accounts` at one `main` commit C, beside the gateway releases, so moving it to a newer commit restarts nothing. [`shell-import/shell-import-timer.py`](shell-import/shell-import-timer.py) (root) prepares, checks and installs it as `muse-shell-import.service` and `.timer`, every 4 hours (Beijing time 02:20, 06:20, …) as `muse-gateway` with the owner's saved connector tokens:

1. On the machine with the repository: `git archive --format=tar -o muse-accounts-<C10>.tar C services/muse-accounts`, where `<C10>` is the first 10 characters of C, and `shasum -a 256 muse-accounts-<C10>.tar > SHA256SUMS`. Copy both into `/opt/muse/platform/operations/shell-import/incoming/` (root only).
2. `shell-import-timer.py prepare C`: checks the sha256 and that the archive is C, extracts it into `/opt/muse/platform/releases/shell-import-<C10>`, and loads the job's modules as `muse-gateway`.
3. `shell-import-timer.py trial C`: one run for an account without tokens, which must stop before any upstream call. When C changes the job's matching or episode rules, this first open makes the next run check every drama again.
4. `shell-import-timer.py install C`: writes both units for C and enables the timer. The timer catches up: when a slot passed while it was off, one run starts at install; otherwise the next run is the next 4-hour slot. `run-now` starts one run and prints its counts; `status` shows the timer, the commit it runs and the last runs; `remove` disables the timer and keeps the import folder.

The script prints states and counts only; it never opens the connector key file, the connector databases or an env file.

<a id="connector-keepalive"></a>
## Connector keepalive

[`connector-keepalive/`](connector-keepalive/) holds `muse-connector-keepalive.service` and `.timer`, which run [`connector-keepalive.mjs`](../../services/muse-accounts/README.md#connectors) every 15 minutes (at :07, :22, :37 and :52) as `muse-gateway`. The service reads the `WorkingDirectory` of `muse-minimal-accounts.service` at every start and runs the file from there, so it always comes from the live release and follows every `switch.sh activate` and `rollback` without a step of its own; when that directory does not end in `/gateway/services/muse-accounts` it stops with exit code 2. Its connector settings repeat the gateway's r41.1 drop-in; change both together.

Install once, after `activate` of the first release whose `services/muse-accounts` contains `connector-keepalive.mjs`:

1. Copy both files to `/etc/systemd/system/` and run `systemctl daemon-reload`. They replace the units of the same names that the 2026-12-04 trial wrote, which ran a copy under `/opt/muse/platform/connector-keepalive-20261204`; that directory can stay, and removing it is a separate logged step.
2. Run `systemctl start muse-connector-keepalive.service`. `systemctl show -p Result muse-connector-keepalive.service` must print `success`, and `journalctl -u muse-connector-keepalive.service -n 10` must show one line per saved token and a `summary` line.
3. Run `systemctl enable --now muse-connector-keepalive.timer` and log the change in the gateway change queue.

`systemctl disable --now muse-connector-keepalive.timer` stops it. A rollback to a release without the file makes every run fail at Node's module lookup; disable the timer before such a rollback.

<a id="spend-audit"></a>
## Spend audit

[`spend-audit/`](spend-audit/) holds `muse-spend-audit.service` and `.timer`, which run [`spend-audit.mjs`](../../services/muse-accounts/README.md#spend-audit) every day at 04:30 Shanghai time over the previous day. The script imports only Node built-ins and runs from `/opt/muse/platform/spend-audit/spend-audit.mjs`, a copy of one main commit's file, so it does not follow gateway releases and needs no gateway restart. The service runs as root only to read the ledger, the generation store and the cloud Muse session logs; `ProtectSystem=strict` leaves only `/var/lib/muse/spend-audit` writable, `PrivateTmp=yes` gives the copies a private `/var/tmp` that disappears with the run, and `PrivateNetwork=yes` takes away the network.

Install, once the owner has agreed:

1. Copy `services/muse-accounts/spend-audit.mjs` from the commit to `/opt/muse/platform/spend-audit/` (mode 0644) and write that commit to `COMMIT` beside it; create `/var/lib/muse/spend-audit` with mode 0700.
2. Copy both units to `/etc/systemd/system/` and run `systemctl daemon-reload`.
3. Run `systemctl start muse-spend-audit.service`. `systemctl show -p Result muse-spend-audit.service` must print `success`, `journalctl -u muse-spend-audit.service -n 5` must show one `[spend-audit]` line ending in 「账本和生成库副本已删」, and the report folder must hold the day's `.md` and `.json`.
4. Run `systemctl enable --now muse-spend-audit.timer` and log the change in the gateway change queue.

`systemctl disable --now muse-spend-audit.timer` stops it; the reports stay. To update the script, copy the new file over the old one and change `COMMIT`.

## Settings for the next release

[`next-release.conf`](next-release.conf) lists the `Environment=` lines the next gateway release writes into its own drop-in. The release scripts copy them into the new drop-in, and the release then empties this file back to `[Service]`.

<a id="socket-activation"></a>
## Socket activation

[`socket-activation/`](socket-activation/) holds two socket units and a drop-in for `muse-minimal-accounts.service`. `muse-minimal-accounts-web.socket` holds `127.0.0.1:19389`, nginx's upstream and the unit's `MUSE_PORT`, and passes it to the gateway as the socket named `web`. `muse-minimal-accounts-model.socket` holds the model relay address and passes it as `model`; write the unit's `MUSE_MODEL_PORT` (and its `MUSE_MODEL_HOST` when that is not `127.0.0.1`) into the file first, since systemd refuses to load it while the placeholder remains. `10-socket-activation.conf` lists both in `Sockets=` and sets `TimeoutStopSec=30`; its name sorts before every release drop-in, so the release scripts still find their own drop-in last. The gateway side, including the shutdown drain and deadline, is in [Listening and shutdown](../../services/muse-accounts/README.md#listening-and-shutdown).

Install in this order:

1. The running release must already contain `services/muse-accounts/systemd-listeners.mjs`: an older gateway ignores the passed sockets and fails with `EADDRINUSE` on the ports systemd holds.
2. Write the model relay port into `muse-minimal-accounts-model.socket`.
3. Copy both socket files to `/etc/systemd/system/` and `10-socket-activation.conf` to `/etc/systemd/system/muse-minimal-accounts.service.d/`, then run `systemctl daemon-reload`.
4. Run `systemctl enable muse-minimal-accounts-web.socket muse-minimal-accounts-model.socket` without `--now`: the running gateway still holds both ports.
5. Switch over with one ordinary outage: `systemctl stop muse-minimal-accounts.service`, then `systemctl start muse-minimal-accounts-web.socket muse-minimal-accounts-model.socket`, then `systemctl start muse-minimal-accounts.service`.
6. Check that the gateway's startup line reads `(web inherited socket, model relay inherited socket)` and that `systemctl show -p TimeoutStopUSec muse-minimal-accounts.service` prints `30s`; a later drop-in that sets `TimeoutStopSec=` overrides this one.

`systemctl restart muse-minimal-accounts.service` restarts only the gateway. systemd keeps both sockets open, so requests that arrive while the old process drains and the new one starts wait in the kernel queue (`Backlog=1024` per socket) instead of receiving 502, and the new process answers them once it listens. Each waits for the drain (at most `MUSE_SHUTDOWN_DRAIN_MS`, 10 s by default) plus the startup time; keep that sum below nginx's `proxy_read_timeout` (60 s unless the site sets another), or the waiting requests receive 504.

Stopping the gateway requires stopping the socket units too: `systemctl stop muse-minimal-accounts-web.socket muse-minimal-accounts-model.socket muse-minimal-accounts.service`. While a socket still listens, the next request on it starts the service again. `systemctl disable` on both sockets keeps them from listening after a reboot. To return to the gateway's own ports, stop the sockets and the service as above, disable both sockets, remove the drop-in, run `systemctl daemon-reload`, and start the service.

A failed start leaves the queued requests hanging: nginx is already connected to the socket, so each request waits until its `proxy_read_timeout` and then receives 504. When the service then reaches its start limit, systemd also stops the sockets and new requests are refused with 502 again. Read the journal after every restart.

The next release script must not SIGKILL the previous process at 25 s, as `r52g-20261204/r52g.py` (`health(kill_after=25)`) and `server/switch.py` do. The gateway ends itself within `MUSE_SHUTDOWN_DEADLINE_MS` (20 s by default) and systemd's `TimeoutStopSec=30` ends it otherwise; a kill at 25 s cuts a longer shutdown, such as one with a raised deadline, in the middle of its store flush. Let the stop timeout be the only kill, and wait at least `TimeoutStopSec` plus the startup time before declaring a start failed. The released scripts stay unchanged.

## Release r40 scripts

The r40 release of 2026-11-28 changed more than the two directories the drivers above replace: it also added a model directory and a drop-in of its own with the public model settings. Its server scripts are in [`r40-20261127/`](r40-20261127/); the commit, paths, model ids and drop-in name are fixed in them for that release.

- `r40-build.sh` builds `<release root>/20261127-r40` from the `main` commit fixed in the script on a copy of the r38 release, whose files are real files, and stops when a write target resolves outside the new directory or is a link.
- `make-models-1128.py` (root) writes the model directory `models-1128`: `models-1126` plus `deepseek-v4.1-flash-abliterated`, `kimi-k3.1-pro` and `kimi-k3.1-pro-highspeed`. It prints ids, counts and digests only.
- `r40.py` (root) has the modes `check`, `stage`, `stage-check`, `stage-stop`, `activate`, `after` and `undo`. Staging runs `muse-r40-staging.service` on `127.0.0.1:19395` with its own test account and directory. `activate` refuses without a passing `stage-check` record, restarts once and returns to the previous release when the health check fails; `undo` removes the r40 drop-in and restarts once.

## Release r41 scripts

The r41 release of 2026-11-28 keeps r40's drop-in and adds one drop-in after it that changes the release path and hands the connector key file to the gateway through `LoadCredential=`. Its server scripts are in [`r41-20261128/`](r41-20261128/); the commit, paths and drop-in name are fixed in them for that release.

- `r41-build.sh` builds `<release root>/20261128-r41` from the `main` commit fixed in the script on a copy of the live r40 release, with the same write-path guard as r40's build.
- `r41.py` (root) has r40's modes. `check` and `activate` look at `/etc/muse/connector.key` with `lstat` only (root:root, 0600, a size that can hold a 32-byte key) and never open it; `activate` refuses until it is right. `stage` gives the staging unit its own temporary key. `stage-check` adds connector states, a fake token tested against the real nexus and 剧壳, expiry, the script-link guard, call records, sealing at rest, delete, and an upstream refusal answered with its reason and logged. `undo` removes r41's drop-in and returns to r40.

## Release r41.1 and r42 scripts

Both releases keep every earlier drop-in and add one after it; their server scripts are in [`r41.1-20261128/`](r41.1-20261128/) and [`r42-20261128/`](r42-20261128/), with the commit, paths and drop-in names fixed for that release. Each `*-build.sh` builds the new release directory from the live release with the write-path checks of r40's build. `r411.py` and `r42.py` (root) have the modes of r41 (`check`, `stage`, `stage-check`, `stage-stop`, `activate`, `after`, `undo`); `stage-check` runs every check of the release before it plus its own.

- r41.1: connector bases are explicit, a connector token goes over plain http only for a connector the owner named (`--allow-plaintext=nexus,drama-shell` on `activate`), and a connector moves to https by itself once its host serves it. `undo` returns to r41.
- r42: chat is never stopped by the quota list, a supplier out of credit reads as unavailable, 剧变's request id is kept, `gpt-6.1-sol` is public, and the 剧壳 upload routes have their own per-minute limit. `undo` returns to r41.1, where an account on a fresh stop list is refused chat again although the reason the console wrote says chat continues; read `check` for the stop list before undoing.

## Release r43 scripts

The r43 release keeps every earlier drop-in and adds one after r42's: it changes the release path, points `MUSE_STUDIO_CONFIG` at the release's own `studio-config.json`, and unsets the retired `MUSE_FEEDBACK_AI_CONFIG`; the public model settings stay in r42's drop-in. Its server scripts are in [`r43-20261128/`](r43-20261128/). `make-r43.py`, run locally with one full `main` commit, writes `r43.py` and `r43-build.sh` from the r42 scripts through text replacements that must each match exactly; running it again moves the release to a newer commit.

- `r43-build.sh` builds `<release root>/20261128-r43` from that commit on a copy of the live r42 release, with the write-path checks of r40's build, and gives the copy a Studio of its own: the copied backend and web files must equal r23's, the backend's `node_modules` link into r5 becomes a copy checked file by file, no link under `studio/` may leave the release, and `studio-config.json` is r23's Studio settings with only the two roots moved into r43, written with r23's owner and 0600 and loaded as the gateway account by the release's own loader.
- `r43.py` (root) has the modes of r42. `stage-check` runs r42's checks, with 剧壳's create route and its records kept in the staging connector folder, and adds `studio-config`, which loads the release's Studio settings through the release's own loader as the gateway account and opens a database in memory with both Node binaries. After the health check, `activate` moves the retired feedback AI file into `/root/retired-20261128` by rename, never opening it, and records the move; a failure there is reported and leaves the gateway on r43. `undo` returns to r42, to r23's Studio settings and to that file's place, after checking that r42's own feedback store opens the live records.

## r44 release scripts

The r44 release keeps every earlier drop-in and adds one after r43's: the release path, `MUSE_CONSOLE_PAGES=/console`, `MUSE_JUBIAN_SYNC=on` and `MUSE_JUBIAN_IMPORT_ROOT=/var/lib/muse-shell-import`; `MUSE_STUDIO_CONFIG` stays on r43's file through r43's drop-in. Its scripts live in [`r44-20261201/`](r44-20261201/); the commit, paths and drop-in name are fixed in them.

- `r44-build.sh` (root) builds `<releases>/20261201-r44` as a copy of r43 whose `gateway/services/muse-accounts` holds the commit's files, keeping the release's own `node_modules`. It checks the archive's commit, its members and that the file differences against r43 equal the git diff it is given.
- `r44.py` (root) has `check`, `stage`, `stage-check`, `stage-stop`, `activate`, `after`, `undo`, `nginx-check`, `nginx-apply` and `nginx-undo`; `local-trial` runs the staging probe on any machine. Staging is `muse-r44-staging.service` on `127.0.0.1:19396` with its own empty state and key and no live environment file. `activate` needs a passing `stage-check` record, restarts once and returns to r43 when the health check fails; `undo` removes the drop-in and restarts once onto r43. The nginx modes give `/console/` a 90-second read timeout and replace the `/data/` web entry with the data station's service, Muse client and health APIs; other `/data/api/` paths answer 404 and other `/data/` pages redirect to `/console/data`. They refuse files whose sha256 differs from the pinned ones, back both files up under `/root`, and show the data station key only as `<hidden>`.

## r45 release scripts

The r45 release (2026-12-01) keeps every earlier drop-in and adds one after r44's with r44's settings plus `MUSE_TEXT_ONLY_MODELS=deepseek-v4.1-flash-abliterated` from `next-release.conf`; nginx is unchanged. Its scripts live in [`r45-20261201/`](r45-20261201/); the commit, paths and drop-in name are fixed in them.

- `r45-build.sh` (root) builds `<releases>/20261201-r45` as a copy of r44 without r44's receipts, whose `gateway/services/muse-accounts` holds the commit's files, keeping the release's own `node_modules`. It checks the archive's commit, its members and that the file differences against r44 equal the git diff it is given.
- `r45.py` (root) has `check`, `stage`, `stage-check`, `stage-stop`, `activate`, `after` and `undo`; `local-trial` runs the staging probe on any machine. Staging is `muse-r45-staging.service` on `127.0.0.1:19397`. `activate` needs a passing `stage-check` record, restarts once and returns to r44 when the health check fails; `undo` removes the drop-in and restarts once onto r44. `after` counts nginx answers for the chat and model-list routes since activation.
- `kimi-off.py` (root, next to `r45.py`, whose helpers it uses) takes `kimi-k3.1-pro` and `kimi-k3.1-pro-highspeed` out of the public list (owner, 2026-12-01 11:15) with a nineteen-z drop-in that overrides r42's `MUSE_PUBLIC_MODEL_IDS` and `MUSE_PUBLIC_MODEL_ROLES`. Its staging (`127.0.0.1:19398`) runs r45 with a synthetic model directory. `stage-check` requires the member's model list to contain exactly the four configured ids in order, with `deepseek-v4.1-flash-abliterated` as text only, and exits nonzero on failure. `activate` requires the latest checks to pass and staging to stop. `undo` removes the drop-in and restarts once, which brings both kimi models back.

## r46 release scripts

The r46 release (2026-12-01 12:23, owner 11:31) closes self-registration: a copy of r45 with the commit's `services/muse-accounts` and a twenty-z drop-in after kimi-off's that sets `MUSE_SELF_REGISTRATION=closed`, so `/register` answers 403. Feishu login and password login for existing accounts are unchanged; r45's and kimi-off's drop-ins stay in force. Its scripts live in [`r46-20261201/`](r46-20261201/) and work like r45's; staging is `muse-r46-staging.service` on `127.0.0.1:19400` and checks the account list after a refused registration to confirm that the attempt created no account. Activation requires a passing staging record for the exact built commit, including the account list check. After restarting the service, it verifies that `/login` returns 200 and `/register` returns 403. `r46.py undo` removes the drop-in and restarts once onto r45.

- `disable-two.py` (root) disabled the two self-registered accounts 董佳琪 (`a95fd033c16b7eb1`) and 董佳棋 (`d08c05d2e818f757`) at 2026-12-01 12:49 for the owner (12:46): it stopped the gateway, set the flag through the gateway's own `store.setDisabled` acting as the owner's account `ylk`, compared all 572 account records (only those two changed, in `disabled` and `revision`), and started the gateway again (13 s). The account file from before is kept at `/root/accounts-before-disable-20261201T124900.json`. The gateway keeps no audit log for disabling, so this entry is the record; re-enabling works the same way with `false`. The script now restores the original account file when the update cannot be verified and only writes a success record after the gateway recovers.

## r47 release scripts

The r47 release (2026-12-01 18:30, owner 18:24) publishes the owner's six models in his order and chains them: a copy of r46 with the commit's `services/muse-accounts`, the `models-1201` directory that `make-models-1201.py write` builds from `models-1128` (adding `deepseek-v4.1-flash-1017` and `gemini-4-argon`/`carbon`/`hydrogen` to the `jubian` route, credentials copied in process and never printed), and a twenty-one-z drop-in after r46's with the directory's `EnvironmentFile`, `MUSE_PUBLIC_MODEL_IDS`, `MUSE_PUBLIC_MODEL_ROLES`, `MUSE_MODEL_FALLBACK_CHAIN` and `MUSE_RETIRED_MODEL_IDS`. Its scripts live in [`r47-20261201/`](r47-20261201/) and work like r46's; staging (`127.0.0.1:19401`) uses a synthetic model directory and checks a member's list: the six in order with their roles, then the retired models marked unavailable. `after` also counts, per requested model, which model answered and which were passed over. `r47.py undo` removes the drop-in and restarts once onto r46 (its old list and `models-1128`).

## r48 release scripts

The r48 release (2026-12-01 19:20, owner 19:15) is r47 plus only the model chain's memory fix (a later model starts from the request's rewritten fields instead of a copy of the whole body); resident memory went from about 3 GB fifteen minutes after r47 to about 1 GB after r48. Its twenty-two-z drop-in only points the unit at r48; r47's drop-in (`models-1201`, the six models, the chain and the retired list) stays. Its scripts live in [`r48-20261201/`](r48-20261201/) and work like r47's (staging on `127.0.0.1:19403`). `r48.py undo` returns to r47; do not go back past r47, because the cloud Bots now name `deepseek-v4.1-flash-1017`.

## r49 release scripts

The r49 release (2026-12-01 22:26, owner's standing approval 20:52) is r48 plus the money ledger: every paid call is held and charged per person. Its twenty-three-z drop-in points the unit at r49 and sets `MUSE_CREDIT_OPENING_BEFORE` (the activation minute: accounts created before it get the one-time opening grant) and `MUSE_MONEY_TREE_FILE`; `activate` first creates `<accounts dir>/credit/` and its mode file. The mode file started at `record` (charges, refuses nobody), as 主脑 asked, until the console's top-up page is live and reminders reach the owner; `r49.py mode enforce` switches it without a restart, and `r49.py mode record` or `off` is the quick undo. Its scripts live in [`r49-20261201/`](r49-20261201/) and work like r48's (staging on `127.0.0.1:19405` also checks the ledger's start line and a member's `/api/muse/credit/me`); `after` also counts the ledger's own journal lines and 402 answers. `r49.py undo` returns to r48; `credit/` stays and is harmless to it.

## r50 release scripts

The r50 release (2026-12-02 12:35, owner's standing approval 2026-12-01 20:52) grants opening credit to accounts without a readable creation time. The feedback inbox removes the daily limit (owner 2026-12-02 09:26) and raises the burst limit from 12 to 30 writes per minute per account and source address. The repository also tracks the owner wallet check below. The twenty-four-z drop-in selects r50 and inherits r49's ledger settings.

The [r50 scripts](r50-20261202/) run staging on `127.0.0.1:19407`. `stage-check` waits for the scheduled opening grant, checks that the legacy probe account receives ¥5,000 and the newer account receives zero, and replays the grant in the staging ledger to verify that the balance and single transfer persist. Before sending feedback, it allows one minute from the start of the check for the member's previous rate window to expire. It expects 30 feedback writes to succeed within one minute on one UTC day, followed by HTTP 429. `local-trial` uses a temporary directory and checks the same grant and feedback behavior.

`activate` and `undo` verify the effective working directory and start command before restarting. `undo --dry-run` checks the current configuration and the r49 drop-in without changing the unit. If the drop-in update, reload, configuration check, or restart fails, the command attempts to restore and verify the previous release. If restoration cannot be verified, it reports the original drop-in path and the failure. `undo` returns to r49 and retains the ledger mode, existing transfers, and feedback. `r50.py mode` reads or sets the paid-call mode. Scheduled grants continue even in `off` mode.

## r51 release scripts

The r51 release (2026-12-02 15:51, owner's standing approval 2026-12-01 20:52; scope from 主脑 12-02 13:0x/13:10) is r50 plus: a model of the owner's chain that is not the last one and answers HTTP 200 with nothing (no text, reasoning, tool call, finish reason or error) is passed over like a refusal, with code `empty_answer`, and its usage is kept in `model_fallbacks`; web search defaults to `deepseek,gpt` and reports the first source's own failure; and the video project store opens beside the account file. Since 14:06 the unit had run a hand-made copy of r50 with a desktop-subtitle route through its own drop-in; the owner chose (15:20) not to keep it, so `activate` moved that drop-in to `/etc/systemd/system/muse-minimal-accounts.service.d.disabled-20261202/` and left its release folder in place. Its twenty-five-z drop-in only points the unit at r51. Its scripts live in [`r51-20261202/`](r51-20261202/) (staging on `127.0.0.1:19413`, because the live gateway holds 19410; staging's own ledger runs in `enforce`). `r51.py undo` returns to r50; `r51.py undo --subtitle` also moves the parked drop-in back, returning to the hand-made subtitle copy.

## r52 and r52b release scripts

The r52 release ran from 2026-12-04 00:43 to 00:56 and was undone: the registration-credit worker loads the live gateway's `credit-store.mjs`, and r52's version rescanned every charge under the write lock at each open, so the gateway's chat holds and settles failed with `database is locked` (two chat requests answered 502 and one charge was not settled). r52b adds the ledger fix: every ledger write waits up to five seconds for another connection's write lock, and only the gateway migrates or backfills, with each one-time backfill marked in the ledger's `meta` table. Its twenty-six-z drop-in only points the unit at r52b. r52b is built on main, so it also carries main's 对照考试名单 reader, which holds no drama while the unit sets no `MUSE_EXAM_FILE` (the live unit sets none). Its scripts live in [`r52-20261203/`](r52-20261203/) (staging on `127.0.0.1:19415`, console on `29620`). `stage` also adds one Feishu sign-up that the live registration activity counts and runs the live registration-credit worker's scan against the staging gateway's files through [`registration-drill.mjs`](r52-20261203/registration-drill.mjs), and `stage-check` runs [`lock-drill.mjs`](r52-20261203/lock-drill.mjs) on a copy of the live ledger: a second process scans it like the worker (opens it without migrating, grants through `transfer`, closes) and holds the write lock 250 ms at a time while the gateway's connection holds and settles, and every hold, settle and scan must succeed. r51's ledger writes do not wait either: `r52.py lock-drill r51` runs the same drill with r51's `credit-store.mjs`, and the worker's scans and the gateway's writes fail with `database is locked`. `activate` first copies the live ledger to `/var/backups/muse-credit/<time>/` (path in `activation.json`), labels the ledger 2 and the video project file 3, and removes the ledger's one-time marks so that r52b re-stamps departments and backfills the bases r51 left. `r52.py undo` removes the marks, labels the ledger 1 and the video project file 2, and returns to r51; removing only the drop-in leaves r51 unable to open either file. Only when the owner decides, `activate --asr-cap=<jobs>,<seconds>` also sets the ASR configuration's two per-account daily limits (UTC day) before the restart and puts the old values back if the activation fails; `r52.py asr-cap` prints them, `asr-cap <jobs> <seconds>` or `asr-cap off` rewrites them for the next gateway start, and `undo` leaves them as they are.

## r52c release scripts

r52c is r52b plus two gateway fixes and nothing else: the voice-slots validator accepts the `registration_sha256` that Muse desktop 1.3.7 sends on `acquire` (r52b answers it 400 `invalid_request`, so the desktop stops registering voices and holds every later dialogue shot of that speaker), and a request to a `gemini-*` upstream model carries tool schemas without non-string `enum` values, which Gemini refuses. The ledger, the video project file, `store.mjs`, `credit-store.mjs`, `package.json` and the Studio cloud files are r52b's, so `activate` and `undo` change no database label or mark. Its twenty-seven-z drop-in only points the unit at r52c. Its scripts live in [`r52c-20261204/`](r52c-20261204/); staging uses r52's unit names, ports and folders, so `r52.py stage-stop` comes first. `activate` copies the live ledger to `/var/backups/muse-credit/<time>/` before the restart and returns to r52b when r52c does not come up; `r52c.py undo` moves the drop-in aside and restarts once onto r52b.

## r52d release scripts

r52d is r52c plus chat charged at 剧变's own amount (owner, 12-04), and nothing else in the gateway: its drop-in also sets `MUSE_CREDIT_SUPPLIER_LOG=jubian/deepseek-v4.1-flash`, so the gateway reads 剧变's call log with the jubian route's key and settles each chat charge again at 剧变's amount with basis `supplier` (every 剧变 route uses the same key, so one log covers all chat); a charge 剧变 does not list within 10 minutes keeps its list price. The ledger schema, the video project file, `store.mjs`, `credit-store.mjs`, `package.json` and the Studio cloud files are r52b's, so `activate` and `undo` change no database label or mark; charges already settled at 剧变's amount stay so after `undo`. Staging's call-log route names a `.invalid` host, so the staging reader starts and fails without reaching 剧变, and `stage-check` requires one start line and one unreadable line. `after` adds the call-log journal lines and the chat charges since activation by basis. Its scripts live in [`r52d-20261204/`](r52d-20261204/); staging uses r52's unit names, ports and folders, so `r52c.py stage-stop` comes first. `activate` copies the live ledger to `/var/backups/muse-credit/<time>/` before the restart and returns to r52b when r52d does not come up; `r52d.py undo` moves the drop-in aside and restarts once onto r52b.

## r52f release scripts

r52f is r52d plus two changes to charging chat and images what 剧变 charged (owner, 12-04: no list-price fallback), and nothing else in the gateway. The call-log reader reads once at start, then at most 16 times in any 20 minutes, at least 37.5 s apart, again once 60% of the time the last read covered has passed and never later than 90 s after it, and it reports two reads that share no request id. A chat or image charge that names 剧变's request id stays `estimated` until 剧变's entry settles it `exact`; at start the gateway waits again for every such charge settled in the last 10 minutes, and a charge 剧变 has not named within 10 minutes stays `estimated` and is counted with its amount in a `supplier_charge_unmatched` journal line. `credit.mjs` and `credit-store.mjs` change without a migration; the ledger schema, the video project file, `store.mjs`, `package.json` and the Studio cloud files are r52d's, so `activate` and `undo` change no database label or mark. Its drop-in sets `MUSE_CREDIT_SUPPLIER_LOG` as r52d's does and sorts after r52d's and the exam list's drop-ins. `stage-check` requires one start line and one unreadable line, as r52d's does. `after` adds the gap and unmatched journal lines and the chat and image charges since activation by kind, state and basis. Its scripts live in [`r52f-20261204/`](r52f-20261204/); staging uses r52's unit names, ports and folders, so `r52d.py stage-stop` comes first. `activate` copies the live ledger to `/var/backups/muse-credit/<time>/` before the restart and returns to r52d when r52f does not come up; `r52f.py undo` moves the drop-in aside and restarts once onto r52d, where charges still `estimated` keep their list price or quote.

## r52g release scripts

r52g is r52f with the call-log reads spread evenly, and nothing else in the gateway. Reads stay at most 16 in any 20 minutes but are at least 75 s apart instead of 37.5 s: r52f read about every 62 s at 12-04 traffic, spent its 16 reads about 16 minutes into each 20-minute window and then paused about 4 minutes, longer than the newest 1000 entries cover, so 1,465 charges stayed `estimated` after the 17:10 pause. The gateway also refuses to start when `MUSE_CREDIT_SUPPLIER_LOG_READS` is too few to read every `MUSE_CREDIT_SUPPLIER_LOG_MS`; the drop-ins set neither. Only `supplier-charges.mjs` changes in the running code, so `activate` and `undo` change no database label or mark and charges keep r52f's rules in both directions. Its drop-in sorts after r52f's. Its scripts live in [`r52g-20261204/`](r52g-20261204/); staging uses r52's unit names, ports and folders, so `r52f.py stage-stop` comes first. `activate` copies the live ledger to `/var/backups/muse-credit/<time>/` before the restart and returns to r52f when r52g does not come up; `r52g.py undo` moves the drop-in aside and restarts once onto r52f.

## r53 release scripts

r53 is the `main` commit that `r53-20261205/r53-build.sh` names in `COMMIT`, which holds every r52g change plus: the owner's 剧变 access token and personal log, connector expiry reminders, the P-C5, P-C8, P-C10, P-C11 and P-C13 log lines, the shutdown drain on SIGTERM and the systemd socket code (the sockets are not installed by this release), video holds, caps and refetches, portraits, supplier amounts in micro-yuan, and task refunds netted against their pre-charges. The ledger, the video project file, `credit-store.mjs`, `store.mjs`, `package.json` and the Studio cloud files are r52g's. At its first start r53 adds the tables `portraits` and `portrait_grants` and the column `generations.cost_micros` to the generation store in place at `user_version` 2, which r52g still opens, so `activate` and `undo` change no database label or mark. Its drop-in sorts after r52g's, keeps `MUSE_CREDIT_SUPPLIER_LOG`, and adds `MUSE_OWNER_ACCOUNT_ID` and `MUSE_GEN_NOTES` (the values registered in the gateway queue on 2026-12-04) and `TimeoutStopSec=30`, which overrides the stability drop-in's 20 s so that the gateway's own 20 s shutdown deadline ends it first. `r53.py` never kills the previous process: systemd's stop timeout is the only kill, as [Socket activation](#socket-activation) requires.

The scripts live in [`r53-20261205/`](r53-20261205/); staging uses r52's unit names, ports and folders, so `r52g.py stage-stop` comes first. Staging runs with the probe administrator as owner, the live `MUSE_GEN_NOTES` and `TimeoutStopSec=30`. `stage-check` adds to r52g's checks the start line with both own ports, the owner-only access token card, the notes parsed by r53's own parser, the 2.0 480p 5 s 9:16 quote and cap of 233 fen from 剧变's public price list, the portrait tables and column in the staging generation store and in the staging console's copy, a copy of the live generation store opened by r53 twice and then by r52g, and a stop drill: a third r53 gateway (`muse-r53-stop-drill.service`, `127.0.0.1:19417`) holding an idle keep-alive connection must stop through systemd in under 20 s without a deadline line or a kill; `r53.py stop-drill r52g` runs the same drill on r52g's gateway. `activate` copies the live ledger and the generation store to `/var/backups/muse-credit/<time>/` before the restart, refuses unless `TimeoutStopUSec` reads `30s` after the reload, and returns to r52g when r53 does not come up; `r53.py undo` moves the drop-in aside and restarts once onto r52g, where the stop timeout is 20 s again and a queued video that names a `portrait:` reference fails without a charge.

## Owner wallet check

[`wallet-check/`](wallet-check/) holds the read-only check installed at `/opt/muse/platform/wallet-check/` on 2026-12-02 for the hourly look at the owner's ledger wallet (主脑 asks for a word below ¥2000 and below ¥1000). `owner-wallet.sh` runs `owner-wallet.mjs` as the gateway user; it opens `credit/credit.sqlite` read-only and prints only spent, held and left in yuan. It reads no key and changes nothing.
