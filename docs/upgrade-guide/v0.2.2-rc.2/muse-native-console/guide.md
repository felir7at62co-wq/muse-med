---
kind: upgrade-guide
description: "Muse Desktop replaces Bot console and asset cards with account-scoped tools and local approvals."
---

# Use the Muse console from a desktop conversation

English | [中文](guide.zh.md)

## Change

Muse Desktop now uses regular workspace conversations. It no longer opens Bot cards for console pages, rankings, connector credentials or project images. Existing conversations and project files stay in place. A saved connector call shows a read-only label that hides its arguments and result.

Privileged console actions require a message from the signed-in person in the local desktop conversation. Replayed, scheduled and delegated messages cannot grant this authority. The six limited reads for topic research and scripts remain available under their existing restrictions. Claiming, releasing or reassigning a script changes ownership independently of production schedules. Desktop omits the old task table, project administration and shared asset library. Workspace navigation and local asset files remain available.

## Migration

1. In custom `muse-account` profiles remove `consolePagesPath`. Keep `consoleTools` enabled for console operations. Leave `connectorTokenSave` unset on Desktop. Open **Personal space** to check **My computers** and **Connector status**. Use the connector's **Settings** link for credentials. Keep tokens out of messages. Remove calls to `museAccount.connectorCardSave` and references to `MuseConnectorCardResult` and `MuseConnectorCardFailure`. Separately configured `muse_connector_token` accepts only `action: "save"`. Remove `action: "card"` requests.
2. Upgrade the console alongside Desktop for `scripts.claim`, `scripts.release` and `scripts.assign`. The operation must return `detachedClaim: true` in both `GET /console/api/muse/abilities` and `POST /console/api/muse/prepare`. Desktop hides unsupported operations and stops before submission if preparation lacks the flag. Leave existing schedules intact.
3. Replace `muse_console_card` with `muse_console_read` for queries and `muse_console_change` for changes. Review sensitive actions on this computer. Final submission through `muse_script_hand_in` also requires one-time approval. If a submission's outcome is unknown, check the original record before trying again.
4. Replace `muse_asset_card` with `muse_asset_manifest` and read `manifest_file` in place of `card_file`. Keep `assets/asset-card.json` and the `assetCard` setting. Replace the `/api/muse-asset/card`, `/api/muse-asset/image` and `/api/muse-asset/pick` routes with the manifest's `version_list`, project-relative files and `pick` argument. Use `muse_asset_generate` only for new images. Desktop no longer posts asset cards to the console.
5. Render `data_station_rank` as a regular tool result. Remove `MuseDataToolOptions.consoleDataPage`, the `bot.drawer.data` and `bot.tool.card` slots and their drawer resource registrations. Replace imports of `Read` and `Text` from `@deepseek-ai/dsh-client-ui-muse-data/client` with `PropsRuntime<'main'>['useResource']` and the `t` property of your own `PropsLocale`.
6. If your plugin uses `@deepseek-ai/dsh-client-ui-muse-account/client`, remove registrations for `bot.background.source`. The slot has no provider in Desktop. Move any `video.*` labels from `settings.museAccount` into your plugin’s locale dictionary. The account page still accepts `videoBatchPollMs` for existing profiles. Rebuild the plugin and confirm the account page opens without requesting video batch updates.
7. Ask `muse_console_read` for `{"do":"abilities"}` in a new desktop conversation and check the actions offered to your account. In a sample project with completed jobs, call `muse_asset_manifest` with just `project`. Confirm the saved versions appear without generating images. Opening a manifest can resume tracking pending jobs and register portraits if enabled.
