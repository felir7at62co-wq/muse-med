# Development environment

English | [中文](README.zh.md)

A second copy of the gateway, the console and the processes beside them, on the production server, running a main commit with its own accounts, data and settings. The owner and staff try a commit here first; production then gets the same files, and only the settings differ.

## What runs

| Dev unit | What it is | Production counterpart |
|---|---|---|
| `muse-dev-gateway.service` | The gateway on `127.0.0.1:29889` | `muse-minimal-accounts.service` |
| `muse-dev-console.service` | The console and download page on `127.0.0.1:29860` | `muse-console.service` |
| `muse-dev-console-export.timer` | The console's export every minute | `muse-console-export.timer` |
| `muse-dev-registration-credit.service` | The production registration-credit worker's code, scanning the dev gateway every 15 seconds | `muse-registration-credit-week-20261203.service` |
| `muse-dev-spend.timer` | Every 10 minutes, copies the dev gateway's model requests and the 剧变 request ids they caused from the journal to `/var/lib/muse-dev/spend` | none |

Dev does not run cloud Muse, the script library copy, the 剧壳 import or the production Feishu account-linking job: they reach production data or outside services with production credentials. Dev has no data station either: the dev console's data board (`/console/data`) answers 503, and the data board is tested read-only on production. [config/peripherals.json](config/peripherals.json) lists every unit that loads gateway or console code and why dev copies it or not; smoke fails when a new such unit is missing there.

Dev stays apart from production: its own users (`muse-dev-gateway`, `muse-dev-console`), data in `/var/lib/muse-dev`, settings in `/etc/muse-dev`, and releases in `/opt/muse/dev/releases` with `/opt/muse/dev/current` pointing at the live one. Dev processes cannot read production files. Dev keeps its own copies of any shared credentials for 剧变 and Feishu. `muse-dev.slice` caps all of dev at 4 CPUs and 4 GB of memory. The sign-in cookie is `__Host-muse-dev`, so a dev sign-in never stands in for a production one. Password self-registration is closed.

`setup` writes `MUSE_ENVIRONMENT=development` from the [gateway template](config/gateway.env) to `/etc/muse-dev/gateway.env`. For signed-in members, `/api/muse.account` reports `development` in the `environment` field. Activating a release leaves this file unchanged.

The [console template](config/console.env) sets `MUSE_ENVIRONMENT=development` separately in `/etc/muse-dev/console.env`. The [console](../../services/muse-console/README.md) opens the script library and hides the five archived navigation entries. If the variable is absent, older installations qualify only when both `MUSE_CONSOLE_COOKIE_NAME=__Host-muse-dev` and `MUSE_CONSOLE_STATE_DB=/var/lib/muse-dev/console/state/state.sqlite` match. Explicit values take precedence. Release activation preserves the existing file.

## Access

The dev site is `https://<dev host>`. A door check stands in front of it: a door password (basic auth, the default) or an address allowlist. The door password stays at nginx and never reaches the gateway. Desktop apps that sign in with a bearer token cannot pass the password door. The browser asks for the door user (for example `team`) and its password first; the dev account is entered on the sign-in page after that. `./dev.sh door-mode open` removes the door so only the gateway's sign-in remains, and `./dev.sh door-mode basic` puts it back; door users and their password files stay. Without the door, anyone who reaches the site can try dev account passwords, and a signed-in account spends real 剧变 money from its dev credit.

For the existing Desktop model catalog, trial budget and chat routes only, nginx forwards a Bearer session in the gateway's accepted format and removes other Authorization schemes; other routes still remove Authorization. The configured door remains in force, as do the gateway's session, origin and spending checks. The basic password door still cannot accept a Bearer session in the same header.

For Feishu sign-in, keep the production redirect URL and add `https://dev.muse.aigc-pipeline.cn/auth/feishu/callback` to the same custom app. The HTTPS callback passes the query and cookies through the configured door to `127.0.0.1:29889`. HTTP rejects this path without redirecting. Neither callback logs the request.

Set `MUSE_FEISHU_LOGIN_CONFIG=/var/lib/muse-dev/gateway/feishu-login.json` and `MUSE_FEISHU_KEEP_PASSWORD_LOGIN=on` in the dev gateway environment. The private file (owner `muse-dev-gateway`, mode `0600`) uses the exact dev redirect URL and `"organizationSync": false`. Leave the department sync override unset. Sign in with the existing dev administrator password and bind Feishu under My account before using Feishu sign-in. A first sign-in with an unbound identity creates an ordinary member.

Behind the door, people sign in with dev accounts. `./dev.sh accounts add <name> --owner` or `--admin` creates one as the console's owner or an administrator, and `--gateway-admin` adds the gateway's administrator flag; its first password is in `/etc/muse-dev/passwords/<name>` on the server, readable only by root. Read a first password in your own terminal with `ssh -S ~/.ssh/muse-server-control root@<server address> cat /etc/muse-dev/passwords/<name>`; `dev.sh` never prints one. `./dev.sh accounts password <name>` sets a password (typed without echo, or one line on standard input) and keeps it in that file, and with `--generate` the server makes a random one; `./dev.sh accounts disable <name>` stops an account signing in and takes it off the console's administrators, and `accounts enable` undoes both. Two probe accounts (`devprobeadmin`, `devprobemember`) exist for smoke.

## Set up once

Every step changes the server; run it only after the owner agrees.

1. Add a DNS A record for the dev host pointing at the server's public address (`<server public IP>`).
2. `./dev.sh retire-old` stops the old `muse-dev-accounts.service` and moves its `/var/lib/muse-dev` aside. `./dev.sh retire-old-undo` puts both back.
3. `./dev.sh setup <dev host> basic` (or `ip <address>,<address>`) creates the users, folders, settings and units. Nothing starts yet.
4. `./dev.sh deploy` builds main, starts dev and runs smoke.
5. `./dev.sh nginx-apply` gets the certificate and opens the site; `./dev.sh door <name> --generate` adds a door user whose password stays in `/etc/muse-dev/passwords/door-<name>` on the server (without `--generate`, you type one without echo).
6. `./dev.sh accounts add <name> --owner` (or `--admin`, plus `--gateway-admin` where production has that flag) for production's owner and each administrator, under the same usernames.
7. `./dev.sh model-key --from-production` copies production's 剧变 key (see Model spending); `./dev.sh model-key` instead installs a test key typed without echo.

## Follow main

`./dev.sh deploy [commit]` builds one commit (default `main`), activates it and runs smoke; a commit that is not on main, such as a branch to try before it merges, needs `ALLOW_OFF_MAIN=1`. `./dev.sh follow` deploys main only when main has moved since it last reached dev (recorded in `~/.muse-dev/followed-main`), so a commit deployed by hand stays until main moves or someone runs `./dev.sh deploy main`.

`./dev.sh schedule-on <HH:MM>` runs `follow` daily through launchd at that time on this Mac's clock. It copies `deploy/dev` and `deploy/common/server-host.sh` from the same commit to `~/.muse-dev/follow`. Missing or uncommitted inputs stop installation before the existing copy is replaced. Run `schedule-on` again to pick up changes to either path. `./dev.sh schedule-off` removes the schedule and the copy.

The Mac must be awake with the master connection open. The scheduled login shell needs the server address at runtime, for example through `MUSE_SERVER_HOST` or `~/.config/muse/server.env`. Each run logs to `~/Library/Logs/muse-dev-follow.log`. A failed `follow` triggers a macOS notification.

A dev release is production's live gateway release plus the git differences from its `SOURCE_COMMIT` to the commit: `services/muse-accounts` replaced (its `node_modules` kept) and the changed files of `integrations/localminidrama/cloud`. The build refuses when the file differences are not exactly the git differences, or when `package.json` or `package-lock.json` changed; a dependency change goes through a full gateway release ([deploy/gateway](../gateway/README.md)). The console comes from the same commit. The download page is built on this machine in a temporary worktree, removed afterwards. Git only reads commits and adds that temporary worktree, so no checkout, branch or main moves, and a build can run while someone works in the main checkout.

A release folder is `/opt/muse/dev/releases/<date>-<time>-<first 10 characters of the commit>` with `platform/`, `console/`, `peripherals/`, `build.json`, `SHA256SUMS` and `LINKS`. The six newest stay. `./dev.sh rollback` goes back to the release before the last activation.

Smoke checks that every dev unit runs the current release inside the dev slice with dev settings only, sign-in works with the dev cookie, the ledger takes a grant and 24 concurrent writes without errors, the console pages answer, the registration worker scans the current gateway, the export ran, and nothing crashed or restarted. With a real model key, one chat as the probe member answers and its 剧变 request id reaches the spending file. It writes `/opt/muse/dev/operations/smoke-<release>.json`.

The paid model smoke uses the direct Desktop route for one configured upstream attempt with `max_tokens: 16`; a 404 or refusal fails the same model and spending gates, with no fallback to ordinary chat. Count its real charge or unresolved hold in the authorized project budget when it is run for that project.

## Model spending

The owner chose on 12-04 that dev calls models with production's 剧变 key. `./dev.sh model-key --from-production` copies, on the server, every provider of production's live model directory whose address is `https://gw.jubianai.net` and the one credential they share into dev's model directory (`/var/lib/muse-dev/gateway/model.json.native`, readable only by the dev gateway). Production's other credentials stay behind, and the key never leaves the server. `/opt/muse/dev/operations/model-key.json` records where the key came from, never the key.

Dev's chats spend real 剧变 money and charge only dev's own ledger: dev accounts have their own balances, granted in the dev console, and production's ledger never sees a dev charge.

剧变's call log (`GET /api/log/token`) lists every call made with the key, with its `request_id` and `quota` (500000 per 元), and cannot tell dev from production. The dev gateway logs each model request with the 剧变 request ids it caused, and `muse-dev-spend.timer` copies those records every 10 minutes from the journal, which keeps about two days on this host, to `/var/lib/muse-dev/spend/jubian-requests.jsonl` (root only). Each line holds `at`, `serverRequestId`, the requested and answering models, `usage` and `jubianRequestIds`. To reconcile a period, take 剧变's call log for it: entries whose `request_id` is in `jubianRequestIds` are dev's, the rest production's. `./dev.sh spend-record` records at once.

## Promote to production

Promotion needs the owner's consent for that release. It copies the dev release that passed smoke, unchanged, into production's release folders.

| Step | Command | What happens |
|---|---|---|
| Check | `./dev.sh promote-check <release>` | Read-only: problems that block promotion and hints (whether production's registration worker trusts the release's `store.mjs`, database versions, Node version). |
| Copy | `./dev.sh promote-copy <release>` | `platform/` to `/opt/muse/platform/releases/<release>`, `console/` to `/opt/muse/console/releases/20261127-console-<commit>`, both verified against the checksums. Nothing restarts. |
| Gateway | `./dev.sh promote-activate <release>` | Copies the production ledger, adds a drop-in that sorts after every existing one, restarts the production gateway once and waits for `/login` 200 and `/register` 403. On failure it removes the drop-in and restarts the release before. |
| Console | `deploy/console/release.sh stage <commit>`, then `switch <commit>` | Stage finds the copied folder and keeps it; switch is the console's usual release. |
| Undo | `./dev.sh promote-undo`, `deploy/console/release.sh rollback` | The gateway goes back to the release before; refused when the ledger or video project versions moved since. |

## Commands

| Command | What it does |
|---|---|
| `./dev.sh check` | Read-only look at the server: dev users, the old dev gateway, ports, units, stray processes, peripherals. |
| `./dev.sh status` | Read-only: current release, commit, base, releases. |
| `./dev.sh build [commit]` / `activate [release]` / `smoke` | The three parts of `deploy`, one at a time. |

`dev.sh` runs on the machine that holds this repository and reaches the server only through the running master connection (`~/.ssh/muse-server-control`, changed with `MUSE_RELEASE_MASTER`). Changing steps run on the server under `systemd-run`, so a dropped connection does not stop them halfway. `MUSE_DEV_REPO` points git at another checkout of the same repository; the daily copy sets it to the main checkout. `build`, `deploy` and `follow` build the download page with `pnpm` and stop before reaching the server when `pnpm` is not on `PATH`; run them from a login shell (`zsh -l`), as the daily copy does.

## Optional novel service

The normal `dev.sh` release omits [novel downloads](../../services/muse-download/README.md#novel-downloads). Start offline and test file retrieval on the dev host over loopback. Development and production share an nginx process and an outbound address. **Obtain separate owner approval for HTTPS file delivery and for the first request to a novel website from the server.**

1. Stage `services/muse-download` and `deploy/dev/novels` from one commit under `/opt/muse/dev/novels/current/`, preserving both paths. Use the existing Node runtime, Python 3.9 or newer with system CAs, and a dedicated `muse-dev-novels` user and group. Check loopback port 29864 is free. The [dev unit](novels/muse-dev-novels.service) creates private state and a group-traversable socket directory. The `unit_texts()` function in `dev.py` excludes this environment's `muse-dev-*` units, so the novel unit needs no [production peripheral entry](config/peripherals.json).
2. **Back up on upgrade only. Skip this step for a first installation.** The private file `$MUSE_DL_DATA_DIR/novels.sqlite` resolves to `/var/lib/muse-dev-novels/novels.sqlite` in the [sample environment](novels/novels.env.example). First startup creates it with `PRAGMA user_version=2`. For an existing store, stop the novel unit and take a consistent backup of its private directory, including any WAL, SHM and stored objects, before starting the new version. Leave version management to the service and production databases untouched.
3. From `/opt/muse/dev/novels/current` install the [original two-chapter sample 纸桥](novels/approved.example.json) as shown below. Its fictitious book ID is `7555555555555555551`. Use only editions cleared for full TXT redistribution. The catalog must be a regular file without symlinks or group or other write permissions.

   ```sh
   install -d -o root -g muse-dev-novels -m 0750 /opt/muse/dev/novels/metadata
   install -o root -g muse-dev-novels -m 0640 deploy/dev/novels/approved.example.json /opt/muse/dev/novels/metadata/approved.json
   ```

4. On first install create `/etc/muse-dev/novels.env` from the sample with root-only access. Uncomment `MUSE_DL_NOVEL_APPROVED_CATALOG=/opt/muse/dev/novels/metadata/approved.json`. The optional `MUSE_DL_NOVEL_INDEX` holds metadata only. The sample works without it. Keep `MUSE_DL_MODE=novels`, `MUSE_DL_NOVEL_NETWORK=off`, `MUSE_DL_PUBLIC_BASE=http://127.0.0.1:29864` and the unit's loopback restriction. Install and start the unit. Restart it after changing editions.
5. Once readiness passes, install [the gateway drop-in](novels/gateway.conf.example) for `muse-dev-gateway.service`. Check `MUSE_MCP_DOOR=on` and ensure the gateway environment file leaves the socket path intact. The gateway discovers tools at startup. Deploy matching gateway and console revisions and keep the console out of the socket group. With a consenting test member, call `novel_info`, `novel_download` (only chapter 2), `novel_job` and `novel_links`. Fetch the short link on the dev host. Check the TXT contains only 风停了 from 纸桥 and matches its SHA-256. Check revocation and expiry prevent retrieval and Hongguo downloads stay disabled. Keep full URLs out of logs.
6. Leave the marker absent and skip `nginx-apply` for loopback checks. After approval, the deployment owner creates an empty root-owned regular file (mode `0600`) at `/etc/muse-dev/novel-files.enabled` and regenerates and checks the dev site. Each [site render](nginx/muse-dev.conf.in) uses this setting to forward `/novel-files/f/` to `127.0.0.1:29864/f/` on the dev TLS host only. Do not include the [reference location](novels/files.nginx.example) a second time. Once verified, set `MUSE_DL_PUBLIC_BASE` to `https://dev.muse.aigc-pipeline.cn/novel-files`, restart the novel unit and request fresh links. For rollback restore the loopback base, remove the marker and regenerate the site.
7. Only after separate approval of the first website request, change the unit's egress restrictions and network switch together under the approved policy. Allow DNS and direct HTTPS to `fanqienovel.com`, `novel.snssdk.com` (Fanqie keyword search only) and `www.qimao.com`. Keep access off if only a proxy is available. Test a small range per approved source and stop on refusal. To disable the service, turn off network access, roll back the location, remove the gateway drop-in, reload affected services and stop the novel unit. Retain the private store.

## Optional Hongguo drama service

The normal `dev.sh` release omits the [Hongguo download service](../../services/muse-download/README.md). As installed, [the dev unit](hongguo/muse-dev-hongguo.service) reaches loopback only: the service starts and answers the gateway, but no request leaves the host, so no download can succeed yet. Development and production share an nginx process and an outbound address, and cloud Muse downloads from Hongguo through that address. **Obtain separate owner approval for the first request to Hongguo from the server and for HTTPS file delivery.**

1. In a built checkout of the release commit run `node deploy/dev/hongguo/pack-runtime.mjs <new directory outside the checkout>`. It copies the plugin directory and the built packages the service loads, then checks that the copy loads on its own. Unpack it on the host as `/opt/muse/dev/hongguo/runtime/`, owned by root and readable by the service group.
2. Stage `services/muse-download` and `deploy/dev/hongguo` from the same commit under `/opt/muse/dev/hongguo/current/`, preserving both paths. Use the existing Node runtime, `/usr/bin/ffmpeg`, `/usr/bin/ffprobe` and a dedicated `muse-dev-hongguo` user and group. The service must not share its user with another service: it yields to cloud Muse by watching for Hongguo download processes of other users, and skips its own user's. Check loopback port 29865 is free.
3. Create `/etc/muse-dev/hongguo.env` from [the sample](hongguo/hongguo.env.example) with root-only access; it holds no secret. Install and start the unit. Its readiness check passes when `GET /v1/status` on the private socket reports a drama engine.
4. Install [the gateway drop-in](hongguo/gateway.conf.example) as `muse-dev-gateway.service.d/hongguo.conf`, check `MUSE_MCP_DOOR=on` and restart the gateway, which discovers the socket only at startup. Novels keep `MUSE_DOWNLOAD_SOCKET`. Keep the console out of the socket group.
5. Ask a consenting member to sign in through Feishu and select the Hongguo download option or request only `dl.use`. Verify `dl_start`, `dl_job`, `dl_jobs`, `dl_links`, `dl_stop` and the grant shown in 「我的电脑」. Check that old connections retain their original scope and other members cannot read or stop the member's jobs. With `MUSE_DL_HONGGUO_NETWORK=off` the example rejects `dl_start` with `drama_offline` before opening a job.
6. After separate approval for the first request, wait for cloud Muse downloads to finish. Adjust egress under the approved policy, set `MUSE_DL_HONGGUO_NETWORK=on` and restart the unit. Use a free sample cleared for download. Try two episodes, then request the whole series. Stop on the first refusal. Compare the catalog with the files, failures and missing episodes. Follow the [download service guide](../../services/muse-download/README.md#interface) after a daily limit. To withdraw, switch back to `off`, restore loopback restrictions and restart the unit.
7. HTTPS delivery requires separate approval. On the development host only, install the [signed file location](hongguo/files.nginx.example) as `/etc/nginx/muse-dev-hongguo.location`. Create the empty root-owned `/etc/muse-dev/hongguo-files.enabled` marker with mode `0600`. Review the site diff, test nginx and reload it gracefully. Switch the public base to the example HTTPS address and restart the download service. Reject plain HTTP delivery. Keep file paths out of logs, redirects and reports. To withdraw, move the marker out and regenerate the site before retiring the unreferenced location.
8. Development sets `MUSE_DL_DAILY_EPISODES=0` explicitly. There is no daily episode or per-member download count cap. The job list defaults to 20 entries per page. Keep single-drama queuing, request pacing, immediate stops on refusal and the free-space check.

## Tests

`python3 -m unittest discover -s deploy/dev/tests` and `node --test deploy/dev/tests/*.test.mjs` check rendering, unit files, peripherals, builds from real git archives, manifests, the daily schedule, the model key copy, the spending records and the registration runner without a server.
