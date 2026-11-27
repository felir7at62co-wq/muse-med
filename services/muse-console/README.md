---
description: "Use and deploy the Muse web console for production scheduling, personal usage and administration."
kind: "package-reference"
---

# Muse console

English | [中文](README.zh.md)

## Summary

Select **Web Console** in the Muse Desktop sidebar or open `/console` on the Muse site to check personal usage and reach the Bot workbench, data station, connected computers and feedback. Administrators also schedule and assign production tasks, check organization usage and monitor services. Create and generate in Muse.

## Pages

- **Overview** (`/console`): links to your usage and the existing Muse website pages. Administration links appear for administrators.
- **My usage** (`/console/usage`): language-model calls, estimated spend, daily call volume and per-model breakdown for the session's account, including when an administrator opens the page.
- **Task table** (`/console/tasks`): administrators create one task per drama and visual style, assign a script editor, generation operator and asset artist, and set kickoff and delivery dates. Search and filter the schedule, switch between timeline, table and board, or inspect assignments and unfilled roles in the four-week staffing view.
- **Projects** (`/console/projects`): search accessible Jingliu projects, read generated-shot counts by episode, and browse project assets. A generated shot means its current video is available.
- **Script library** (`/console/scripts`): search published Workshop scripts, read and download a version's episode text, and open its linked Jingliu project. Workshop supplies script access and available versions.
- **Generation records** (`/console/records`): totals for today, 7 days or 30 days in Asia/Shanghai calendar days; spend by person and department; one row per model request with route, outcome, token counts, duration and estimated cost; filters by department, person, route, model and status; CSV export of up to 10,000 rows. Exported cells that start like a spreadsheet formula are prefixed with `'`.
- **Spend** (`/console/spend`): estimated spend, requests, people and unpriced requests for this month, last month, 7 or 30 days; one bar per day; ranking by department, person or model.
- **Services** (`/console/services`): systemd state, start time, restart count and release of each configured service, and per-route request volume, failure rate and average duration over the last 24 hours.

## Access

The console forwards the viewer's `__Host-muse` session cookie to the loopback account gateway. Each page request checks the session and administrator role through `/api/muse/identity`. Administrator pages that need the member directory also require an authorized response from `/api/workbench?scope=organization`. Missing or expired sessions receive 401 with a sign-in link. A member opening an administrator route receives 403. Gateway failures return 502.

The project and script pages read the viewer's data through the existing same-origin Jingliu and Workshop workbench routes. Both upstream services apply their own account and resource permissions to each request.

## Data

`export.mjs` runs as the gateway service user from a one-minute timer. It reads the gateway's `requests.sqlite` read-only and writes `export.sqlite` with the same metadata columns, re-reading the last 30 minutes so finished requests replace active ones, and a per-day table by account, route and model for range totals. It keeps 120 days. The target uses a rollback journal and mode 0640 with group `muse-console` so the console opens it read-only. The first run copies all history: about 3.5 minutes and 760 MB for 2.85 million rows.

Estimated spend applies a versioned price table (`MUSE_CONSOLE_PRICES_FILE`) per route and model: uncached input, cache-hit input and output per million tokens, in CNY. Requests without a matching row are counted as unpriced rather than as zero. Estimates are not supplier bills.

The console owns a separate SQLite file for production schedules. A new file starts with an empty task table. Back up this file with the console state.

## Configuration

`deploy/console.example.env` lists every variable. `MUSE_CONSOLE_GATEWAY_ORIGIN` must be a plain loopback HTTP origin. `MUSE_CONSOLE_SERVICES_FILE` lists `{id, name, unit, release?}` entries; `release` is a symlink whose target names the running version. Invalid configuration stops the process at startup.

Set `MUSE_CONSOLE_TASKS_DB` to an absolute path inside the console's writable state directory to enable the task table. Set `MUSE_CONSOLE_PUBLIC_ORIGIN` to the browser-facing Muse origin to authorize form submissions. The systemd unit creates the private `/var/lib/muse-console/tasks` directory.

## Deployment

1. Create the `muse-console` system user and group, `/var/lib/muse-console/export` owned by `muse-gateway:muse-console` with mode 2750, and copy this directory to a release under `/opt/muse/console/`, pointing `current` at it.
2. Install the environment file as `/etc/muse/console.env` (read by systemd), the price and service files under `/etc/muse-console/` owned by `root:muse-console` with mode 0750 for the directory and 0640 for the files, and the units in `deploy/`. The console user cannot enter `/etc/muse`.
3. Run `muse-console-export.service` once and wait for the first copy; then enable `muse-console-export.timer` and start `muse-console.service`.
4. Add `deploy/nginx-console.conf` inside the site's TLS server block before the catch-all location, test the configuration and reload nginx.
5. Verify `/console/healthz` returns `ok`. Check that an anonymous request to `/console` returns 401, a member can open their own usage, and an administrator can open the generation records. In a development deployment with task storage enabled, open the task table as an administrator and save a test task.

Rollback removes the nginx locations and stops the console and the timer; the gateway is not touched. The console stops within 10 seconds of SIGTERM.

## Tests

Run `node --test` in this directory with Node 22.12 or later.
