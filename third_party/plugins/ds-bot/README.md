# Muse Bot

English | [中文](README.zh.md)

## Summary

Create persistent Bots and group chats in Muse. Each Bot keeps its own conversation, working directory, model selection, and settings. Open Settings → General → Mode to switch between the Bot workspace and the native Agent view.

## Use Bots

Use the Bot sidebar to create a Bot or a group chat. Open a Bot's details to see its sessions and work, choose a model, or adjust its permissions. The conversation list includes ordinary Muse sessions from the selected workspace.

Configure accounts and chat bindings in Settings → IM. An account managed by the IM plugin can be linked when that plugin advertises support for external Bot consumers. The IM plugin manages the connection. Muse Bot owns linked chat bindings and replies.

## Build and verify

Muse Desktop builds the pinned Bot package from this directory. The desktop composition mounts the `bot` row on the `short-drama` preset together with the existing Muse account and tools. The [source inventory](MUSE_SOURCE.json) records Muse's local edits.

Run the focused package checks from the repository root.

```sh
pnpm --dir third_party/plugins/toolchain run test:bot
```
