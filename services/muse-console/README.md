---
description: "Use and deploy the Muse web console for production scheduling, personal usage and administration."
kind: "package-reference"
---

# Muse console

English | [中文](README.zh.md)

## Summary

Select **Web Console** in the Muse Desktop sidebar or open `/console` on the Muse site to check personal usage and reach the Bot workbench, data station, connected computers and feedback. Administrators also schedule production tasks, check organization usage and monitor services. Create and generate in Muse.

## Pages

- **Overview** (`/console`): links to your usage and the existing Muse website pages. Administration links appear for administrators.
- **My usage** (`/console/usage`): language-model calls, estimated spend, daily call volume and per-model breakdown for the session's account, including when an administrator opens the page.
- **Task table** (`/console/tasks`): administrators create tasks and set kickoff and delivery dates. With the local schedule, create one task per drama and style, assign a script editor, generation operator and asset artist, search and filter the schedule, switch between timeline, table and board, and inspect assignments and unfilled roles in the four-week staffing view. With a Feishu schedule, view the configured table and open its Feishu view. Enter or clear the Jingliu project ID in the editor to manage the link. The console verifies access before accepting a new link. Changing or clearing the project link resets the task's delivery status.
- **Projects** (`/console/projects`): search accessible Jingliu projects, read generated-shot counts by episode, and browse project assets. A generated shot means its current video is available. When task storage is enabled, administrators can mark or clear delivery for a linked task in the project detail. The project and task table show the same delivery status.
- **Script library** (`/console/scripts`): search published Workshop scripts, read and download a version's episode text, and open its linked Jingliu project. Workshop supplies script access and available versions. When task storage is enabled, administrators can open a task draft from a published version. For version 1, select **用 V1 建排期**. The draft carries the title, style and exact script version. When that version is linked to a Jingliu project the viewer can access, the draft also carries the project ID. The task joins the schedule after the administrator saves it.
- **Generation records** (`/console/records`): totals for today, 7 days or 30 days in Asia/Shanghai calendar days; spend by person and department; one row per model request with route, outcome, token counts, duration and estimated cost; filters by department, person, route, model and status; CSV export of up to 10,000 rows. Exported cells that start like a spreadsheet formula are prefixed with `'`.
- **Spend** (`/console/spend`): estimated spend, requests, people and unpriced requests for this month, last month, 7 or 30 days; one bar per day; ranking by department, person or model.
- **Services** (`/console/services`): systemd state, start time, restart count and release of each configured service, and per-route request volume, failure rate and average duration over the last 24 hours.

## Access

The console forwards the viewer's `__Host-muse` session cookie to the loopback account gateway. Each page request checks the session and administrator role through `/api/muse/identity`. Administrator pages that need the member directory also require an authorized response from `/api/workbench?scope=organization`. Missing or expired sessions receive 401 with a sign-in link. A member opening an administrator route receives 403. Gateway failures return 502.

The project and script pages read the viewer's data through the existing same-origin Jingliu and Workshop workbench routes. Both upstream services apply their own account and resource permissions to each request.

## Data

`export.mjs` runs as the gateway service user from a one-minute timer. It reads the gateway's `requests.sqlite` read-only and writes `export.sqlite` with the same metadata columns, re-reading the last 30 minutes so finished requests replace active ones, and a per-day table by account, route and model for range totals. It keeps 120 days. The target uses a rollback journal and mode 0640 with group `muse-console` so the console opens it read-only. The first run copies all history: about 3.5 minutes and 760 MB for 2.85 million rows.

Estimated spend applies a versioned price table (`MUSE_CONSOLE_PRICES_FILE`) per route and model: uncached input, cache-hit input and output per million tokens, in CNY. Requests without a matching row are counted as unpriced rather than as zero. Estimates are not supplier bills.

For the local schedule, the console stores tasks in a separate SQLite file. A new file starts with an empty task table. Back up this file with the console state. See the [production schedule database upgrade guide](../../docs/upgrade-guide/v0.2.2-rc.2/muse-console-schedule/guide.md) before opening a version 1 file.

## Configuration

See `deploy/console.example.env` for the base environment settings. `MUSE_CONSOLE_GATEWAY_ORIGIN` must be a plain loopback HTTP origin. `MUSE_CONSOLE_SERVICES_FILE` lists `{id, name, unit, release?}` entries; `release` is a symlink whose target names the running version. Invalid configuration stops the process at startup.

Set `MUSE_CONSOLE_TASKS_DB` to an absolute path inside the console's writable state directory to enable the task table. Set `MUSE_CONSOLE_PUBLIC_ORIGIN` to the browser-facing Muse origin. The console uses it to authorize submissions and to verify Workshop versions and Jingliu project access with the current Muse session. The systemd unit creates the private `/var/lib/muse-console/tasks` directory.

### Feishu schedule

Set `MUSE_CONSOLE_FEISHU_SCHEDULE_CONFIG` to the absolute path of a private JSON file with `viewUrl`, `appConfigFile` and `mapping`. The optional `refreshMs` accepts an integer from 5,000 to 300,000 milliseconds and defaults to 30,000. The URL must be an HTTPS Feishu Bitable link with the exact table and view parameters, in the form `https://<tenant>.feishu.cn/base/<base token>?table=<table ID>&view=<view ID>`. Use an absolute `appConfigFile` path to a separate private JSON file with the enterprise custom app's `appId` and `appSecret`, and `appType: "custom"` if specified. The app needs permission to read the view and its fields, query the view's records, retrieve table records by ID, and write table records. Give only the file owner access to both files on POSIX.

Map each key to an object with the stable Feishu field `id` and numeric `type` from its metadata. Single-select text writes must match an existing option name.

| Mapping key | Feishu field type | Requirement |
|---|---|---|
| `project` | Text (1) | Required drama title |
| `style` | Text (1) or single select (3) | Optional visual style |
| `delivered` | Checkbox (7) or single select (3) | Required delivery status. For single select, set `deliveredOption` to the existing option ID that marks delivery. A blank cell or any other existing option counts as undelivered. Set `pendingOption` to a different existing option ID, or `null` to clear the cell when undoing delivery. |
| `jingliuProjectId` | Text (1) or hyperlink (15) | Optional project link. Hyperlinks point to the configured Muse project page with the `project` query parameter. |
| `workshopScriptId`, `workshopVersion` | Text (1) or number (2) | Optional positive integer references to the exact Workshop script and version |
| `kickoff`, `deadline` | Date (5) | Optional dates in Asia/Shanghai |
| `board`, `copyright` | Text (1) or single select (3) | Optional schedule fields |
| `notes` | Text (1) | Optional notes |
| `editorId`, `generationId`, `assetId` | Single-person field (11) | Optional role references. Edit role assignments in Feishu. |

In Feishu mode, the task table shows the selected view's visible columns and records in the order returned by Feishu. Scroll the grid to view all fields and records with the column headers and first field pinned. Automatic refresh runs while the page is visible, preserves the grid's scroll position, and pauses while an editor is open. Select **刷新** to read the view again. An initial read failure shows an error. A refresh failure labels the previously displayed rows as stale until a read succeeds. For a new task or delivery change, the console checks the current Muse administrator and any linked project access, writes to Feishu, and reads back the saved record. A delivery change updates the mapped delivery field. The view filter determines whether a newly saved record appears in the task table.

`MUSE_CONSOLE_TASKS_DB` is also required in Feishu mode. The console stores create receipts in the separate `${MUSE_CONSOLE_TASKS_DB}.feishu.sqlite` file so a retry can return the original record. This file also stores any unmapped style, project ID, script ID or script version by Feishu record ID. Back up the file with the console state. The local SQLite schedule is a separate source used with Feishu mode off.

## Deployment

1. Create the `muse-console` system user and group, `/var/lib/muse-console/export` owned by `muse-gateway:muse-console` with mode 2750, and copy this directory to a release under `/opt/muse/console/`, pointing `current` at it.
2. Install the environment file as `/etc/muse/console.env` (read by systemd), the price and service files under `/etc/muse-console/` owned by `root:muse-console` with mode 0750 for the directory and 0640 for the files, and the units in `deploy/`. The console user cannot enter `/etc/muse`.
3. Run `muse-console-export.service` once and wait for the first copy; then enable `muse-console-export.timer` and start `muse-console.service`.
4. Add `deploy/nginx-console.conf` inside the site's TLS server block before the catch-all location, test the configuration and reload nginx.
5. Verify `/console/healthz` returns `ok`. Check that an anonymous request to `/console` returns 401, a member can open their own usage, and an administrator can open the generation records. In a development deployment with task storage enabled, open the task table as an administrator and save a test task.

Rollback removes the nginx locations and stops the console and the timer; the gateway is not touched. The console stops within 10 seconds of SIGTERM.

## Tests

Run `node --test` in this directory with Node 22.12 or later.
