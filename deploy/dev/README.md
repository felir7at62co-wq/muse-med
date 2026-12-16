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

Dev does not run cloud Muse, the script library copy, the 剧壳 import or the Feishu account links: they reach production data or outside services with production credentials. Dev has no data station either: the dev console's data board (`/console/data`) answers 503, and the data board is tested read-only on production. [config/peripherals.json](config/peripherals.json) lists every unit that loads gateway or console code and why dev copies it or not; smoke fails when a new such unit is missing there.

Dev stays apart from production: its own users (`muse-dev-gateway`, `muse-dev-console`), data in `/var/lib/muse-dev`, settings in `/etc/muse-dev`, and releases in `/opt/muse/dev/releases` with `/opt/muse/dev/current` pointing at the live one. Production's data, settings and keys are invisible to every dev process, except the copy of production's 剧变 model key described under Model spending below. `muse-dev.slice` caps all of dev at 4 CPUs and 4 GB of memory. The sign-in cookie is `__Host-muse-dev`, so a dev sign-in never stands in for a production one. Dev has no Feishu sign-in and refuses self-registration.

`setup` writes `MUSE_ENVIRONMENT=development` from the [gateway template](config/gateway.env) to `/etc/muse-dev/gateway.env`. For signed-in members, `/api/muse.account` reports `development` in the `environment` field. Activating a release leaves this file unchanged.

## Access

The dev site is `https://<dev host>`. A door check stands in front of it: a door password (basic auth, the default) or an address allowlist. The door password stays at nginx and never reaches the gateway. Desktop apps that sign in with a bearer token cannot pass the password door. The browser asks for the door user (for example `team`) and its password first; the dev account is entered on the sign-in page after that. `./dev.sh door-mode open` removes the door so only the gateway's sign-in remains, and `./dev.sh door-mode basic` puts it back; door users and their password files stay. Without the door, anyone who reaches the site can try dev account passwords, and a signed-in account spends real 剧变 money from its dev credit.

For the existing Desktop model catalog, trial budget and chat routes only, nginx forwards a Bearer session in the gateway's accepted format and removes other Authorization schemes; other routes still remove Authorization. The configured door remains in force, as do the gateway's session, origin and spending checks. The basic password door still cannot accept a Bearer session in the same header.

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

The normal `dev.sh` release omits downloads. The deployment owner can stage [the private service](../../services/muse-download/README.md#novel-downloads) separately. The development and production services share an outbound address. Get explicit approval before the first website request from the server. Do not install a package or change production as part of this setup.

1. Stage `services/muse-download` and `deploy/dev/novels` from the same revision under `/opt/muse/dev/novels/current`. Use the existing dev Node runtime, Python 3.9 or newer with system CAs, and a dedicated `muse-dev-novels` system user and group. Check that loopback port 29864 is available. The [unit](novels/muse-dev-novels.service) creates a private state directory and a group-traversable socket directory. Keep [the environment](novels/novels.env.example) at `/etc/muse-dev/novels.env` readable only by the system manager. Do not import gateway credentials.
2. Keep `MUSE_DL_NOVEL_NETWORK=off` and the loopback-only unit rule. Start the optional service first. Its local readiness check verifies that the service offers only novel downloads. Install [the gateway drop-in](novels/gateway.conf.example) for `muse-dev-gateway.service` and check that its environment file does not override the intended socket. The gateway needs `MUSE_MCP_DOOR=on`. Discovery runs at startup. Deploy the matching console and gateway changes together and keep the console out of the socket group.
3. Include [the file route](novels/files.nginx.example) only in the development TLS virtual host. Verify the origin, prefix and port match the private service. Exclude the full URL from logs, monitoring, redirects and caches at every hop. Keep the route in the dev template when regenerating nginx. Test first with an invented licensed edition. Check member consent, revocation, expiry and that the drama API is absent.
4. Only after approval, allow DNS resolution and outbound HTTPS to `fanqienovel.com`, `novel.snssdk.com` (Fanqie keyword search only) and `www.qimao.com` through the approved egress policy. The reader needs direct TLS and does not use proxy environment variables. Keep access disabled if only a proxy is available. Change the unit's loopback restriction under the approved policy and the service network switch together. Verify one small range per authorized source and stop on refusal. To roll back, remove the dev route and gateway drop-in, reload the affected services, then stop the novel service and retain its private store.

## Tests

`python3 -m unittest discover -s deploy/dev/tests` and `node --test deploy/dev/tests/*.test.mjs` check rendering, unit files, peripherals, builds from real git archives, manifests, the daily schedule, the model key copy, the spending records and the registration runner without a server.
