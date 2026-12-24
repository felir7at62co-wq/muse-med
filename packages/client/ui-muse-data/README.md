---
description: "Workspace tab and account-backed data resources for compatible drawer hosts."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-muse-data

English | [中文](README.zh.md)

## Summary

Conversations use the regular tool row for rankings. The desktop keeps its workspace tab. A separate host may declare the optional `bot.drawer.data` slot.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

Where a Bot panel declares the slot, the **数据** tab lists the data station's platforms — 红果, 抖音, 绿泡泡, 番茄 and 七猫 — with each one's ranking count or collector state. Picking one opens it in a panel tab of its own on its 全收录 view: every work the station collected on that platform, newest first, with a search box over title, author, ID, description and tags. Next to it are its rankings by level (for example 男频 · 阅读榜 · category) for a day, week or month, with the platform's own two metrics and a button that quotes a work into the conversation. 红果 adds 转写 on each ranking row and a 储备 page with the transcription stock's filters, search, episode progress and 立即转写. Reads and 立即转写 go through the `museAccount` data-station methods as the signed-in member, so the station records that member as the requester. The tab registers once the account Host's Remote and the resource registry are present.

The standard tool view displays `data_station_rank`. The archived ranking and connector cards have no live registrations.



The **Workspace** tab shows the folder of the current conversation and adds another folder through the directory picker.

## Model Experience

### Opening the tabs

#### What the model sees

Opening a tab contributes no prompt, tool or Session event. **Quote** and 转写 put text into the conversation's message box through the drawer slot's `quote` prop; the model sees it only once the user sends it.

#### Token effect

Opening a tab does not use model tokens.

#### KV Cache effect

Viewing the tabs leaves the model prefix unchanged.

## Known Limitations and Deferred Work

- The data tab reads only through the signed-in Muse account; a profile without the account Host shows no data tab.
- Chat apps such as Feishu show no card. The `data_station_rank` description asks the model for a top-10 table when a message carries a chat-app group label; private chat-app messages carry no label, so there the model may answer without the table.
- **Quote** and **Ask Muse to look** do not move keyboard focus to the message box.

### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
