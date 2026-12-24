---
kind: upgrade-guide
description: "每个 Bot 只保留一条连续会话：详情页的会话列表和「新建会话」取消，并行工作改由后台任务承担。"
---

# 一个 Bot 一条对话

English | [中文](guide.zh.md)

## Change

This applies only to separate profiles that still run DS Bot. Muse Desktop now uses workspace conversations. See the [desktop console migration guide](../muse-native-console/guide.md).

Desktop used to let one Bot hold several open conversations at once. The Bot's details page listed them, **新建会话** opened another, and a Bot could work in one while you read another. The same Bot therefore split its memory of the work across parallel parts.

Now each Bot has one continuous conversation. The details page lists no parallel sessions and offers no **新建会话** button. When a chat grows past its context line, the Bot rolls over to a fresh part on its own and keeps the earlier parts as history in the same conversation. Work that used to go to a second open conversation belongs to a background task: sending a message to a busy Bot moves the running work to a background task, and the Bot starts the new message in the foreground.

Anyone who used a Bot's second conversation, or anything that expected **新建会话** in the details page, is affected. Every earlier conversation is kept as history of its Bot: nothing is deleted, and its messages still appear where the Bot's history is read.

## Migration

1. Open a Bot's details page: the session list and **新建会话** are gone. To start unrelated work, send the Bot a message; if it is busy, that work moves to a background task by itself.
2. To keep work apart, use a second Bot or a background task instead of a second conversation.
3. Confirm by sending a busy Bot a second message: the first piece of work appears in the Bot's background work, and the reply arrives in the one conversation.
