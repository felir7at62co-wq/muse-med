---
description: "The Session event that hides a Muse connector token sent in a conversation, and the pure message projection that live and detached readers apply."
kind: "package-reference"
---

# @deepseek-ai/dsh-muse-connector-token-mask

English | [中文](README.zh.md)

## Summary

A person may send a 消耗, 剧壳 or 剧变 token in a Muse conversation so that `muse_connector_token` stores it. This package declares the `muse-account/connector-token-masked` Session event that records the decision to hide that token, and the pure projection that replaces it with a placeholder in every earlier message. The event names only the call; the projection reads the token from that call's logged arguments. Live Sessions, restore, and detached readers such as session query and persistence verification derive the same masked messages.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

[`dsh-muse-account`](../muse-account/README.md) registers `connectorTokenMaskProjection` through `ctx.sessions.registerMessageProjection()` and appends the event after a model's own `muse_connector_token` call: `session.append('muse-account/connector-token-masked', { callId })`. The installed Session format catalog lists the same projection for detached readers. Other code uses the exported helpers for the same text rules: `normalizeConnectorToken()` removes surrounding blanks, a leading `Bearer ` and trailing semicolons as the gateway does; `connectorTokenTail()` returns the last four characters of a token of at least 12; `connectorTokenPlaceholder()` builds the placeholder; `holdsConnectorToken()` finds a token as written or as a JSON string carries it; `hideTokensInTitle()` replaces a token, or the leading part of one that a title was cut inside, with `TITLE_TOKEN_PLACEHOLDER`. `MUSE_CONNECTORS` lists the connector ids and `CONNECTOR_NAMES` their Chinese names.

The event is accepted only when its data is exactly a nonempty `callId` naming a `muse_connector_token` assistant tool call on the current surface, or a call a `run_code` program made that an earlier `tool/ptc-dispatch-start` event records, whose arguments hold a `token` of at least eight characters after normalization. Any other event is rejected before commit.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Event declaration, connector ids and names, token text rules, and the projection |

### How the projection applies

The projection derives the current message of every surface node before the event, finds the named call, and replaces both the plain token and its JSON-escaped form in text, reasoning, and tool-call arguments. Images, files, and tool-list changes are not changed. A message without the token keeps its identity; a changed message is frozen. Messages appended after the event are not changed.

### Why it is a separate package

The Session format catalog must assemble the projection for detached readers, and `dsh-muse-account` already depends on the catalog through session query. This package depends only on `dsh-llm`, `dsh-session` and `dsh-util-values` and imports nothing that a browser cannot load.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Plugin-owned message projections](../../../.agents/notes/implemented/architecture/2026-09-11-plugin-owned-message-projections.md) — why the owning package supplies a pure interpreter and the catalog assembles it.
- [`dsh-muse-account`](../muse-account/README.md) — the `muse_connector_token` tool, who may store a token, and the refusal of other tool calls that carry it.
- [Session subsystem](../../../docs/subsystems/session.md#plugin-owned-message-projections) — how Session validates, applies, and replays message projections.

-----

<a id="model-experience"></a>
## Model Experience

### Hidden connector token

#### What the model sees

In every message that was on the surface when the event was appended, the token reads as `[<name>，尾号 <tail>，已从对话中隐去]`, where `<name>` is 消耗 token, 剧壳 token, 剧变账号令牌 or 剧变对账令牌 (连接器 token for any other value), and the `，尾号 <tail>` part appears only for a token of at least 12 characters. The person's message, the model's reasoning and reply in that step, and the call's own arguments all carry the placeholder.

#### Token effect

The placeholder replaces the token, so the request grows or shrinks by the difference in length at each occurrence.

#### KV Cache effect

The event changes earlier messages, so the next request reuses the provider cache only up to the first message that held the token. Later requests keep the placeholder and reuse the new prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Short tokens are not hidden** — the event refuses a call whose token is shorter than eight characters after normalization, because replacing a short string would also change ordinary words; the tool rejects such a token without storing it.
- **Only the named call's token** — the projection hides the token of one `muse_connector_token` call. A call a `run_code` program made is found in its `tool/ptc-dispatch-start` event, read as logged JSON because this package does not depend on the PTC package; a message or result after the event is not changed.
- **A token a program prints** — a `run_code` program that prints the token puts it in a result that follows the masking event, so the result keeps it.
- **What was sent before the event** — the person's message and the call reached the model provider, including the copy the title model read, and the log keeps them; hiding changes only later requests.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
