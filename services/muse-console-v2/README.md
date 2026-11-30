---
description: "Preview the Muse Console V2 task table and configure its Feishu schedule."
kind: "reference"
---

# Muse Console V2

English | [中文](README.zh.md)

## Summary

Administrators can view and edit a configured Feishu schedule, create a task from the current finalized script version, and mark or undo delivery in a linked project. Console V2 also provides its own task table, script library, projects, quota, connectors, and asset library.

## Local preview

Run this command from the repository root with Node.js 22.12 or later and open the loopback URL it prints.

```sh
node services/muse-console-v2/fixtures/feishu-preview.mjs
```

The preview uses twelve sample records and in-memory databases. You can edit schedule fields and create sample tasks. Changes last until the preview process exits.

## Feishu configuration

Set `MUSE_CONSOLE_FEISHU_SCHEDULE_CONFIG` to the absolute path of a private JSON file with `viewUrl`, `appConfigFile`, and `mapping`. Use the exact Feishu table and view URL and map the supported columns to their field IDs and types. If the service uses systemd credentials, provide the schedule as `feishu-schedule.json` and the application as `feishu-app.json`, and use `feishu-app.json` for `appConfigFile`. Other installations use the absolute path to a private application JSON file. The service also needs `MUSE_CONSOLE_SEGMENTS_FILE` pointing to its audience group configuration.

## Tests

Run the local HTTP tests from the repository root. They exercise the native console navigation, manager and member access, date editing, the finalized script draft, and project delivery and undo with a simulated Feishu API.

```sh
node --test services/muse-console-v2/test/feishu-schedule.spec.mjs
```
