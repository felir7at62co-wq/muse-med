---
description: "Muse workspace tab and read-only summaries of connector calls in conversation history."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-muse-data

English | [中文](README.zh.md)

## Summary

The **Workspace** tab shows the current conversation's folder and lets you add another. In saved conversations, the **Connector token** row hides the original arguments and result. Ranking queries use the standard tool view.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Open **Workspace** in the right sidebar to see the current folder. Choose **Add workspace** and select a folder to open its workspace. Cancel to keep the current workspace. If the picker or workspace fails to open, the tab shows an error and you can try another folder.

Ask for rankings in the conversation. The [Muse account Host](../../host/muse-account/README.md) provides the `data_station_rank` tool. Opening the sidebar does not fetch rankings.

Saved `muse_connector_token` calls appear as a read-only row with no form or expandable details. This view leaves the stored Session events intact.

<a id="model-experience"></a>
## Model Experience

### Viewing the workspace and history

#### What the model sees

Viewing the tab or a saved `muse_connector_token` row adds no prompt, tool or Session event.

#### Token effect

Viewing the tab or a saved row uses no model tokens.

#### KV Cache effect

Viewing the tab or a saved row leaves the model request prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Add workspace** stays disabled until the client provides a directory picker.
- This package no longer provides a data drawer, ranking cards or connector forms, even when an older host declares their slots.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

Keep the read-only connector row available without sign-in. The default tool view can expose raw arguments from saved calls.

</details>
