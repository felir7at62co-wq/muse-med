---
description: "The rank card and connector fill-in card in conversations, the workspace tab of the right sidebar, and the data station tab for a Bot panel that declares the `bot.drawer.data` slot (Muse's own does not)."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-muse-data

English | [中文](README.zh.md)

## Summary

A data station rank card (数据榜) appears in a conversation when the Bot reads a ranking. Open **Workspace** from the right sidebar's **+** menu to see the current folder or pick another. The package also registers the data station's **数据** (Data) tab for a Bot panel that declares the `bot.drawer.data` slot, but the Muse desktop's Bot panel (DS Bot) has not declared it since the owner removed the data station entry from the client on 2026-11-27, so no 数据 tab shows in the Bot drawer, in a Bot's chat or in a group chat.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

Where a Bot panel declares the slot, the **数据** tab lists the data station's platforms — 红果, 抖音, 绿泡泡, 番茄 and 七猫 — with each one's ranking count or collector state. Picking one opens it in a panel tab of its own on its 全收录 view: every work the station collected on that platform, newest first, with a search box over title, author, ID, description and tags. Next to it are its rankings by level (for example 男频 · 阅读榜 · category) for a day, week or month, with the platform's own two metrics and a button that quotes a work into the conversation. 红果 adds 转写 on each ranking row and a 储备 page with the transcription stock's filters, search, episode progress and 立即转写. Reads and 立即转写 go through the `museAccount` data-station methods as the signed-in member, so the station records that member as the requester. The tab registers once the account Host's Remote and the resource registry are present.

A `data_station_rank` result draws a rank card (数据榜) in the conversation: inside the Bot's message bubble through the `bot.tool.card` slot, and in place of the tool row through `tool.call.toolview`. The card shows the list Muse read, 10 works at a time; **Show 10 more** adds 10 and reads the station again once the card shows more than the result holds, up to 50. Its category, platform, list and date chips change only the card: they read the station again as the signed-in member through the `museAccount` methods `dataRankOptions` and `dataRank`, and mark the card **You changed this** with **Restore** back to Muse's list. A later page Muse read stays whole until the filters change. **Quote** puts a work into the message box as a quote, and **Ask Muse to look** puts the list's `muse rank` request into an empty draft, or after a draft as a quote. **Open in the console** opens the web console's 数据榜 page that the result names in a browser, at the card's current platform, category, list, dates and search words (`platform`, `category`, `list`, `from`, `to` and `q`); the card shows no link unless that page is https, or http on a loopback host, without a user name. A running call shows a row, and a call without a card shows a row that opens to its result text.

A `muse_connector_token` result that shows a card draws a connector fill-in card (填写卡) in the same two places. It asks for one connector's token in a password field, and for the 剧变 billing token also the 剧变 user id; **Save** sends them through the `museAccount` method `connectorCardSave` with the Session and the call, so neither reaches the model or the Session log. A saved card shows the connector, its state and the token's last four characters. The Session's `museConnectorCards` projection keeps that state, so a reopened page offers no second save. A failed save names its reason and keeps the form. Any other `muse_connector_token` call shows a row that opens to its result text, never to the call's arguments, which may hold a token. The card of the 剧变 account token also tells the person how to get one: sign in to 剧变 in the browser, open the developer tools, find the `Admin-Token` cookie and copy its value, and the token expires, so it is fetched the same way again; a saved card whose token is expired shows the same advice. The cards of the other connectors show none.

The **Workspace** tab shows the folder of the current conversation and adds another folder through the directory picker.

## Model Experience

### Opening the tabs

#### What the model sees

Opening a tab contributes no prompt, tool or Session event. **Quote** and 转写 put text into the conversation's message box through the drawer slot's `quote` prop; the model sees it only once the user sends it.

#### Token effect

Opening a tab does not use model tokens.

#### KV Cache effect

Viewing the tabs leaves the model prefix unchanged.

### The rank card

#### What the model sees

The card draws from the result's presentation metadata, which the model's copy of the result leaves out. Its filters, **Show 10 more** and **Open in the console** work without the model; the model sees a quote or the `muse rank` request only once the user sends it, and then calls `data_station_rank` with that request.

#### Token effect

The card uses no model tokens until the user sends a quote or the request.

#### KV Cache effect

Using the card leaves the model prefix unchanged.

### The connector fill-in card

#### What the model sees

The card draws from the result's presentation metadata, which the model's copy of the result leaves out. The token typed into it goes to the account Host, never into a model request; after a save, the account Host's notice tells the model which connectors were saved ([`dsh-muse-account`](../../host/muse-account/README.md)).

#### Token effect

The card itself uses no model tokens; the account Host's notice is counted there.

#### KV Cache effect

Using the card leaves the model prefix unchanged.

## Known Limitations and Deferred Work

- The Muse desktop's Bot panel does not declare `bot.drawer.data`, so the 数据 tab never shows there (DS Bot, 2026-11-27); the tab's code stays for a panel that declares the slot.
- The data tab reads only through the signed-in Muse account; a profile without the account Host shows no data tab.
- Chat apps such as Feishu show no card. The `data_station_rank` description asks the model for a top-10 table when a message carries a chat-app group label; private chat-app messages carry no label, so there the model may answer without the table.
- **Quote** and **Ask Muse to look** do not move keyboard focus to the message box.

### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
