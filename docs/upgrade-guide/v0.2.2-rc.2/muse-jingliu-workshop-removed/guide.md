---
kind: upgrade-guide
description: "Muse no longer connects to the Jingliu studio or Script Workshop; their tools, sidebar pages and drawer tabs are removed."
---

# Muse removes Jingliu and Script Workshop

English | [中文](guide.zh.md)

## Change

Muse no longer connects to the Jingliu studio or to Script Workshop. The `jingliu_*`, `muse_billing`, `script_finalize`, `script_library` and `workshop_script_editor` tools are gone, together with the studio and Workshop pages in the right sidebar and their sign-in. In the Bot drawer the 镜流 and 剧本 tabs are gone; 资产库 and 数据 remain, and the data tab moves to the `@deepseek-ai/dsh-client-ui-muse-data` package, which also keeps the right sidebar's Workspace tab. The Bot sidebar's credit button, the Jingliu balance and ledger under Settings → 余额与费用, the company page's Credit tab and the `company_credit` tool are removed; the spending limit stays. `episode_subtitles` and `jianying_draft` accept `source: "local"` only. Generated cards read the transcription board and the Bots' model tokens. The account gateway is unchanged.

## Migration

1. Local project folders, Session history and downloaded media stay where they are. A Jingliu project or a Workshop script stays on its own server; export what you still need from there before that service stops.
2. Remove `MUSE_JINGLIU_ORIGIN`, `MUSE_JINGLIU_MEDIA_HOSTS`, `MUSE_JINGLIU_LOCAL_PREVIEW` and `MUSE_SCRIPT_WORKSHOP_ORIGIN` from Desktop environments; Muse no longer reads them. A profile patch that still configures `jingliu-connection`, `tool-jingliu`, `workshop-connection` or `ui-jingliu` rows names packages that no longer ship; delete those rows.
3. Build subtitles and Jianying drafts from local project folders. For production through Jubian, follow [Jubian becomes an optional production channel](../huanchang-video-default/guide.md).
