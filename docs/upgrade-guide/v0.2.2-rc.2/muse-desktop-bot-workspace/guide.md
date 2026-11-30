---
kind: upgrade-guide
description: "Muse Desktop opens the native Bot workspace and loads it under the `bot` profile row."
---

# Muse Desktop Bot workspace

English | [中文](guide.zh.md)

## Change

Muse Desktop opens the native Bot workspace by default. The shipped `ds-bot` bundle provides the `bot` row, and its production Bots use the `short-drama` preset and Jubian tools. Agent mode opens the ordinary Session interface. The built-in Bot workspace stores its state in `$DSH_HOME/bot`. Previously saved Sessions and the legacy `$DSH_HOME/muse-bot` directory keep their existing locations.

## Migration

1. Keep the original application home, Session logs and both Bot directories with the profile backups. The workspace reads the state in `$DSH_HOME/bot`; legacy Bot state remains in its own directory.
2. Use the bundled `bot` row. Remove or leave disabled any custom duplicate Bot rows in the desktop profile patch. The retired `muse-bot` identifier stays disabled.
3. If startup reports a separate `ds-bot` installation in the reserved Desktop profile, exit Muse and back up `$DSH_HOME/profiles/desktop/package.json`. Move only `profiles/desktop/node_modules/ds-bot` to a private backup outside `node_modules` and remove its old `dependencies.ds-bot` entry if present. Keep the `dsh.profile.bundles` list and the Bot state directories.
4. Open Muse and check that the Muse Bot is present. Use Agent mode to open a previously saved Session. Check the Jubian connection in Settings → Connectors before sending a production request.
