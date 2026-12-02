# Muse Bot

English | [中文](README.zh.md)

Muse Bot is the Muse adaptation of [DS Bot](https://github.com/Fei2411/DS-Bot). It supplies the team sidebar, persistent Bot conversations, group chats and Bot settings. [The source inventory](../sources.json) identifies the upstream source and license.

## Desktop use

Click **New production conversation** and enter a name to start a dedicated Bot conversation. The sidebar shows the main Muse Bot, other Bots, and group chats. Select any of them to continue its conversation.

Open **Search** in the sidebar and select **Conversation history** to browse recent unarchived ordinary conversations. Enter part of a title to narrow the list. Select a conversation to continue it. Use the ellipsis menu to create a custom Bot, group chat, or section. Bot details show current and earlier Sessions, permissions, and the working folder. Open **Files** at the top of Bot details to browse project files. Group settings control members, reply order, and shared working folders.

On the Web client, Settings → General → Classic Agent mode opens the ordinary Session interface. Click **Back to Muse** in that sidebar to return to Bot mode. Switching leaves running work in its Session. Desktop and built Web use the same Bot and Session stores for a given Host.

## Jubian production

Open Settings → Connectors → Jubian to configure the connection. When Jubian models are available, choose the current Session's video model in the conversation composer or from the Bot's details. The Short Drama preset uses Jubian to manage projects, scripts, assets, video generation, and review. Existing permissions and confirmation prompts apply to paid requests.

## Use dsh-im for IM

The [native IM integration](../README.md#muse-remote-desktop-and-feishu) owns platform accounts, credential migration, and message authorization. Open Settings → Advanced settings → IM to select an existing IM account and link it to a Bot. Inbound messages for the linked account then go to its Bot. Unlinked accounts continue in the native IM interface. Existing Feishu permissions and chat bindings remain under the applicable account settings.

## Data and backups

DS Bot keeps the team roster, chats' Bot identities, and memory under `bot/` in the active Harness home. The messages themselves are in the Session store. Older Muse builds used `muse-bot/` for their Bot state, which remains available for archive recovery. Back up the Harness home while its Host is stopped to capture the Bot state and Session history together.

The Host holding the team's write lock can change its data. Another instance reading the same team is read-only. Separate test runs use separate Harness homes.

## Source and packaging

The [bundle patch](cordis.patch.yml) registers `ds-bot` with row ID `bot` and the `short-drama` preset. Muse supplies product updates, account access and model routes. The package build rebuilds the browser and Office entries from source, retains the upstream phone link artifact, and removes the upstream search provider and standalone doctor command.

Run `npm run --prefix third_party/plugins/ds-bot build` to regenerate the retained browser and Office entries. Run `pnpm --dir third_party/plugins/toolchain run test:bot` to check the approved Host composition and archive contents. [Upstream development documentation](https://github.com/Fei2411/DS-Bot/tree/5e9b7da8882da3b68d8a0624342708c2150a9156/ds-bot) covers the standalone project.

## License

[Apache-2.0](LICENSE). [Muse source notes](MUSE_SOURCE.json) and the [notice](NOTICE) record attribution and local adaptations.
