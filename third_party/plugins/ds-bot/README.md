# Muse Bot

English | [中文](README.zh.md)

Muse Bot is the Muse adaptation of [DS Bot](https://github.com/Fei2411/DS-Bot). It supplies the team sidebar, persistent Bot conversations, group chats and Bot settings. [The source inventory](../sources.json) identifies the upstream source and license.

## Desktop use

The Bot sidebar opens with the main Muse Bot at the top. Open a Bot to continue its conversation, or create a Bot and set its role, instructions, model and working folder. The Bot's details show its current and earlier Sessions, permissions and working folder. Group settings control members, reply order and shared working folders. Desktop and built Web use the same Bot and Session stores for a given Host.

Open the Muse sessions row for ordinary conversations. Settings → General → Classic Agent mode opens the ordinary Session interface. Click Back to Muse in that sidebar to return to Bot mode. A surface switch leaves running work in its Session. Existing Sessions remain in the Harness Session store.

## Jubian production

Open Settings → Connectors → Jubian to configure the native Jubian connection. A Bot's details offer the native video model selector for its current Session when the Host provides Jubian models. The Short Drama preset uses Muse's Jubian tools for projects, scripts, assets, video generation and review. Existing permissions and confirmation prompts apply to paid requests.

## Use dsh-im for IM

The [native IM integration](../README.md#muse-remote-desktop-and-feishu) owns platform accounts, credential migration and message authorization. Open Settings → IM to select an existing IM account and explicitly link it to a Bot. Inbound messages for the linked account then go to its Bot binding. Unlinked accounts continue in the native IM interface. Existing Feishu permissions and chat bindings remain under the applicable account settings.

## Data and backups

DS Bot keeps the team roster, chats' Bot identities, and memory under `bot/` in the active Harness home. The messages themselves are in the Session store. Older Muse builds used `muse-bot/` for their Bot state, which remains available for archive recovery. Back up the Harness home while its Host is stopped to capture the Bot state and Session history together.

The Host holding the team's write lock can change its data. Another instance reading the same team is read-only. Separate test runs use separate Harness homes.

## Source and packaging

The [bundle patch](cordis.patch.yml) registers `ds-bot` with row ID `bot` and the `short-drama` preset. Muse supplies product updates, account access and model routes. The package build rebuilds the browser and Office entries from source, retains the upstream phone link artifact, and removes the upstream search provider and standalone doctor command.

Run `npm run --prefix third_party/plugins/ds-bot build` to regenerate the retained browser and Office entries. Run `pnpm --dir third_party/plugins/toolchain run test:bot` to check the approved Host composition and archive contents. [Upstream development documentation](https://github.com/Fei2411/DS-Bot/tree/5e9b7da8882da3b68d8a0624342708c2150a9156/ds-bot) covers the standalone project.

## License

[Apache-2.0](LICENSE). [Muse source notes](MUSE_SOURCE.json) and the [notice](NOTICE) record attribution and local adaptations.
