---
kind: upgrade-guide
description: "Muse Desktop offers the official Jubian MCP for production requests. Choose the video model for your project. The conversation selector and default video model are retired."
---

# Jubian becomes an optional production channel

English | [中文](guide.zh.md)

## Change

In 0.2.2-rc.2, Desktop's tool search offered the Jubian production tools for ordinary production requests, such as generating a video or creating a project. Each conversation had a video-model menu and the `jubian_video_model` question tool, and new conversations started with `doubao-seedance-2.5` on `FZ_HUAN_CHANG`.

Desktop now offers `jubian_official` for ordinary production requests. The Host no longer mounts the direct tools, the conversation video-model menu or a default video model. Existing conversations, project files, downloaded media and submitted jobs stay in place.

Users with old direct credentials and profiles or scripts that relied on conversation video selection need to update their setup.

## Migration

1. To follow an existing Jubian job, use the original service and its task ID.
2. Sign in to Muse and save your official MCP key under **Settings → Jubian**. Select **Verify connection** to check directory access.
3. Choose the project model from the available models and specifications. Confirm the saved project, shots and price before submitting a paid request. The tool count only confirms directory access.
