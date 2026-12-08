# Backup pause and checkpoints

The station keeps its data in one PGlite database (PostgreSQL 17 compiled to WebAssembly) that only one process may open. A file-level backup is consistent only while nothing writes. This page describes the control socket that holds the database still for a backup without stopping the station, and the timed checkpoints that keep the write-ahead log small.

## Why a pause instead of a stop

Stopping the station for a copy costs more than the copy. The service answers requests again only about six and a half minutes after it starts, and the shutdown rewrites several gigabytes. A pause keeps the process running: the station checkpoints, holds the database, lets the backup script copy the changed files, and releases it.

## The control socket

Setting `MUSE_DATA_BACKUP_SOCKET` to an absolute path of at most 100 bytes opens a unix socket with three routes. The path must differ from `MUSE_DATA_CONSOLE_SOCKET` and sit in a directory the service user can write, for example `/run/muse-data/backup.sock`. The socket file has mode `0600`, owner the service user, so only that user and root can connect. Without the setting the routes do not exist. A socket that cannot be opened is logged as `backup socket off` and the station keeps running.

| Route | Effect |
|---|---|
| `GET /backup/status` | The state (`idle`, `waiting` or `paused`), the last finished pause, the longest hold, and the last checkpoint of the timer. |
| `POST /backup/pause?seconds=N` | Waits for the running queries to finish, takes the database, runs `CHECKPOINT`, and answers `200` with `heldSince`, `expiresAt` and `checkpointMs`. Every other query waits and runs after the release. `409` when a pause exists, `503` when running work keeps the database busy beyond `MUSE_DATA_BACKUP_PAUSE_WAIT_SECONDS` (default 60), `400` for a bad `seconds`. |
| `POST /backup/resume` | Releases the database and answers once other queries can run again. `409` when nothing is paused. |

A pause lasts at most `MUSE_DATA_BACKUP_PAUSE_MAX_SECONDS` (default 120, range 5 to 600); a request for fewer seconds is honored. When the time is up the station lets go by itself, so a backup script that dies never leaves the station stuck.

```sh
curl --unix-socket /run/muse-data/backup.sock -X POST 'http://localhost/backup/pause?seconds=60'
# copy the files that changed since the hot copy
curl --unix-socket /run/muse-data/backup.sock -X POST 'http://localhost/backup/resume'
```

## The backup script

`deploy/data-backup.sh run` runs on the server as root and copies the data directory into `backups/mirror/live` and the `access/` directory into `backups/mirror/access`. It takes the release lock `/srv/muse-data-web/.release.lock`, so it never overlaps a release or another backup, and `data-backup.sh check` tests every precondition without copying: the service is active, the socket answers and is idle, and there is room beside the mirror.

1. Hot passes: `rsync` while the station keeps writing, repeated until one takes at most `MUSE_BACKUP_HOT_TARGET_SECONDS` (default 10). The result of a hot pass is not a backup.
2. `POST /backup/pause`, then a delta copy of the PGlite files, a checksum pass over the files changed since the last hot pass began, and a comparison of every file's name, size and modification time between source and copy.
3. `POST /backup/resume`. A resume that answers `409` means the pause had ended by itself before the copy was done, and the backup is marked failed.

`backups/mirror/STATE` starts with `INCONSISTENT` while a backup runs or after one failed, and with `CONSISTENT` only after the comparison and the resume both succeeded. The script resumes the station on any failure. Settings come from `MUSE_BACKUP_*` environment variables whose defaults are the cloud's paths; the top of the script lists them. Exit status 3 means a precondition failed and nothing was touched.

## What the pause guarantees

The held transaction writes nothing, and the checkpoint has flushed every earlier change, so the PGlite files in the data directory stay as they are until the release. A copy made inside the pause opens like a database that was shut down right after a checkpoint: start-up has no log to replay.

Other files in the data directory are written by other parts of the station and are not covered: the `crawl-queues/` directory, `fanqie-details.json`, `feishu-directory.json`, `script-files/` and `novel-files/`. Each of them is replaced or appended one file at a time, so a copy needs a final comparison of those files taken after the last pass, not a pause.

Queries that wait during a pause are not refused, but a caller with a short timeout sees it. Keep the held time short: copy the bulk of the data before the pause, and use the pause only for the final pass.

## Timed checkpoints

PostgreSQL starts a checkpoint by itself when the log grows past `max_wal_size`, and a separate checkpointer process does it. The station runs PostgreSQL as a single process without a checkpointer, so size never triggers one: the only checkpoints are the one at start-up and the one at a clean shutdown. The log therefore grew without bound between stops (3141 segments of 1 MB before the stop of December 8, about 2.5 GB a day), and after a forced kill the next start had to replay everything written since the last checkpoint.

`MUSE_DATA_CHECKPOINT_MINUTES` (default 30, `0` leaves them off, at most 1440) runs `CHECKPOINT` on a timer. After each one, a crash replays only the log written since then, and PostgreSQL removes log segments beyond `max_wal_size` instead of keeping them. A run waits behind a backup pause like any other query. Each run is logged as `checkpoint finished in N ms`, a failure as `checkpoint failed: …`, and both appear in `GET /backup/status` when the socket is open.
