---
kind: upgrade-guide
description: "Muse Desktop enables the bundled Bot workspace and its settings shell in the Desktop profile."
---

# Muse opens the Bot workspace

English | [中文](guide.zh.md)

## Change

The Desktop profile now includes `ds-bot` and mounts it as `bot`. A new profile opens the Bot workspace. Classic Agent mode exposes the native workspace and existing Session history. Bot conversations use the existing `short-drama` preset. Muse supplies updates to the bundled plugin with the application.

## Migration

1. Before upgrading, preserve the application home with its Session files and Bot directories. The workspace reads Bot state from `$DSH_HOME/bot`. Leave any older `$DSH_HOME/muse-bot` archive in place.
2. If the Desktop profile has an old custom Bot insertion, review the backed-up `$DSH_HOME/profiles/desktop/cordis.patch.yml` and apply the intended settings to the bundled `bot` row. Keep one active Bot row.
3. Open Muse and verify that the Bot sidebar appears. To open earlier ordinary Sessions, open Settings → General and switch to classic Agent mode and select the conversation from workspace history.
