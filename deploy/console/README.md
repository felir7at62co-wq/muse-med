# Release the console

English | [中文](README.zh.md)

Release one commit of `services/muse-console` to `muse-console.service` (the `/console` web console) on the cloud server, then check it, watch it for a while or roll it back. Every release needs the owner's approval first.

## Prepare

Run [release.sh](release.sh) on the machine that holds this repository; it needs `ssh` and `git`. The server uses `flock` and `sha256sum`. It reaches the server in one of two ways. While a master connection runs (by default `~/.ssh/muse-server-control`, changed with `MUSE_RELEASE_MASTER`), every command goes through it and never falls back to a direct login. Without one, set `MUSE_RELEASE_DIRECT=1` to log in as root with your own ssh key to the address in `MUSE_SERVER_HOST` (or the line `MUSE_SERVER_HOST=<address>` in `~/.config/muse/server.env`; there is no default, and the script stops with how to set it), or to the whole destination in `MUSE_RELEASE_SERVER`.

Build the download page at the same commit first: `pnpm --filter @deepseek-ai/dsh-muse-download-web run build` writes `tmp/muse-download-web`; name another folder with `DOWNLOAD_DIR`.

## Release

| Step | Command | What you see |
|---|---|---|
| Stage | `./release.sh stage <commit>` | `copied`, `download-copied`, `syntax-ok`, `config-ok`, and last the release that is live now. The live service is untouched. A failed validation exits nonzero. |
| Dry run | Your own read-only script, run as `muse-console` in the new release folder | The new code reading real data, to check its results. Nothing is written. |
| Switch | `./release.sh switch <commit>` | `previous …`, `export-ran`, and last `active=active local=401` (401 is right without a login). |
| Watch | `./release.sh watch 15` | A line every 3 minutes: release, state, restarts, error lines since the switch, public answer. Clean is 0 restarts, 0 errors and public 200. |
| Roll back | `./release.sh rollback` | Back to the release that was live before the last switch, restarted. Config and timers stay as the switch installed them. |
| Look | `./release.sh check` | The live release, service state, a few answer codes and the last log lines. |

A release folder is `20261127-console-<first 10 characters of the commit>` under `/opt/muse/console/releases/` on the server, and `/opt/muse/console/current` points at the live one. Before a switch, `/root/stage-console/previous` records the old release, which rollback uses.

A successful stage records the full commit and checksums of its configuration and units in `/root/stage-console/<commit>/`. Before changing the live service, `switch` checks that record and the staged files for the requested commit. If validation fails after configuration staging starts, that commit needs a successful stage again.

`switch`, `rollback` and the connector toggles exit nonzero unless the service is active and the local `/console/scripts` request returns 401. A failed health check can occur after changes have been applied. Check the live state before retrying or rolling back.

Keep restarts apart: the data station, cloud Muse and the gateway each watch for a while around their own restarts, so ask whether one is planned before releasing.

## Configuration and secrets

| Setting | Default | Meaning |
|---|---|---|
| `CONNECTORS` | `true` | The connector page; `./release.sh connectors-on` or `connectors-off` changes it on the server and restarts. |
| `SHELL_IMPORT_ROOT` | `/var/lib/muse-shell-import` | The 剧壳 import folder. |
| `DATA_SOCKET` | `/run/muse-data/station.sock` | The data station's socket. |
| `ROLES_FILE` | unset | A local roles.json; unset keeps the server's installed `/etc/muse-console/roles.json`. |

[console.env](console.env) holds only addresses, paths and switches; `stage` prepares it with the settings above, and `switch` installs it as `/etc/muse-console/console.env`. [20-console-v2.conf](20-console-v2.conf) is the systemd drop-in: it reads the service's original `/etc/muse/console.env` first, then this file, and grants write access to the state folders. The timer and export units come from `services/muse-console/deploy/` at the commit being released.

The knowledge base reaches the console through `muse-console-knowledge-copy.timer`. Every 10 minutes it runs `knowledge-copy.sh`, installed as `/opt/muse/console/libexec/knowledge-copy.sh` outside the release folders so that a rollback keeps it. When `/var/lib/muse-cloud/workspace/知识库` has a new commit, `muse-cloud` packs its commits into a git bundle, `muse-console` clones the bundle, and one rename puts the clone in place of `/var/lib/muse-console/knowledge/company`. Neither root nor the console runs git in the cloud Muse's repository, no git setting is changed, and uncommitted drafts are not copied. The copy keeps every commit, so 公司图 names a page's last commit author when its frontmatter names none. [knowledge-sources.json](knowledge-sources.json) names that copy, and pages without `privacy` are read by everyone signed in (owner 12-04); `switch` installs it as `/etc/muse-console/knowledge-sources.json`, `stage` checks it with the configuration, and `switch` runs the copy once and prints `knowledge-copied` with the page count.

No key, token, password or cookie is in this folder or passes through the script. Secrets live only on the server, in the service's original `/etc/muse/console.env` and the gateway's own files. The script never reads them; the config check prints only `config-ok` or `config-error`.
