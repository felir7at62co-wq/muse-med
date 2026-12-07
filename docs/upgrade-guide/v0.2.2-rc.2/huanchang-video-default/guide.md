---
kind: upgrade-guide
description: "Jubian is no longer Desktop's default production channel: tool search offers it only when a request names 剧变, and the conversation video-model selector and default video model are retired."
---

# Jubian becomes an optional production channel

English | [中文](guide.zh.md)

## Change

In 0.2.2-rc.2, Desktop's tool search offered the Jubian production tools for ordinary production requests, such as generating a video or creating a project. Each conversation had a video-model menu and the `jubian_video_model` question tool, and new conversations started with `doubao-seedance-2.5` on `FZ_HUAN_CHANG`.

Desktop now mounts `tool-jubian` without `sessionVideoSelection` or `defaultVideoModel`. Tool search offers the `jubian_*` tools only when the request names 剧变, and they need the token saved under **Settings → Connect → Connectors → Jubian**. Conversations have no video-model menu and no preselected video model. Existing conversations, project files, downloaded media and submitted Jubian jobs stay where they are.

Users who produced media through Jubian without naming it, and profiles or scripts that relied on the conversation video selection, are affected.

## Migration

1. To follow an existing Jubian job, use the original service and its task ID.
2. To produce through Jubian, save the token under **Settings → Connect → Connectors → Jubian**, then name 剧变 in the request and the video model it should use.
3. Confirm by asking Muse to list your Jubian projects: the `jubian_*` tools answer, and a request that does not name 剧变 is not routed to them.
