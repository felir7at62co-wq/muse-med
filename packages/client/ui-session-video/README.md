---
description: "Inspect recorded videos and original visual segments in the Chat video director, and request Agent advice or modifications in the same conversation."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-video

English | [中文](README.zh.md)

## Summary

Follow cloud video generation in Chat and play the result as soon as it is ready. Choose episodes, videos and original visual segments while keeping the draft in the same conversation. Select videos across episodes, request Agent review, then describe changes in ordinary chat. Advice links return to the exact recorded source range.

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

The independent [Muse video bundle](../../bundle/muse-video-ui/README.md) installs this presentation and its media service together.

This package owns the optional Muse video workspace. In **Settings → General → Muse video workspace**, turn it on or off without restarting or reloading the page. The accepted switch persists in the profile through the native configuration forms. Disabling releases this presentation's registrations and preview media while preserving the conversation, draft, attachments, recorded files and running Agent tasks. Re-enabling creates a fresh presentation scope without duplicate controls. The settings row remains available while the package is installed.

The Muse Desktop composition mounts this UI and the [Session video service](../../drama/session-video/README.md). Ordinary Web profiles do not activate either package by default. A custom composition retains the canonical `ui-session-video` entry id for its live settings and needs both rows plus the native Chat, Deliverables, locale, renderer and Remote services.

```yaml
- insert:
    - id: session-video
      name: '@deepseek-ai/dsh-session-video'
    - id: ui-session-video
      name: '@deepseek-ai/dsh-client-ui-session-video'
      config:
        pixelsPerSecond: 48
```

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Live switch for the complete conversation presentation; also available in General settings |
| `pixelsPerSecond` | `48` | Positive timeline scale; one second occupies this many horizontal pixels |

The Host validates this non-secret presentation policy and includes it in the page bootstrap. A new page reads the resolved value before registering the surface; accepted live settings replace the startup switch. The `enabled` field is volatile and changes only presentation registrations, even when configuration HMR is disabled. It is separate from media-processing limits owned by the Session video service.

Chat shows submission and generation progress for a Jubian video task. When the task records a playable result, the video director replaces the progress card in place, even if the result arrives in a later turn. The card reports a confirmed generation failure. A playable result with no matching submission in the loaded history shows the director at the result. Each distinct recording gets one director card for generation or delivery. When Chat shows both the generation result and its file delivery, the director stays with generation. When the generation result is outside the loaded history, the file delivery shows the director.

When you ask to watch, review, or compare footage, Chat offers a playback card next to your request for videos recorded in the same conversation. An exact video reference takes precedence. If several playable videos match, choose one in the card. Press Play to start playback. The card makes no generation request.

After a Jubian project progress card in the same conversation, ask to see the shots that just finished. The director starts with the project's latest confirmed playable shot and offers other recent verified videos. Expand **Select a segment** to mark start and end times and play just that range. Specific video references, filenames and attachments retain their own playback scope.

The director shows a large Play button, playback time and a progress bar by default. Generation and delivery cards start with their own recording. When the conversation has another playable video, the director offers one selector to switch that card's preview. Switching preserves the draft and its video references. Open **Select a segment** to show the detected segments and timeline zoom. Each card keeps its own shot selection. Press Play once to start playback. When a cached copy of a cloud video becomes available during loading or playback, the player starts or continues playback from that request.

Use **Conversation videos** in the conversation header to browse the recorded inventory in a separate player at the end of Chat. Video selection and advice links open that player at the recorded location. The header control can close the inventory player. Portrait and landscape media fit at their original aspect ratios.

The inventory player shows the episode and current video package. Its episode selector filters the recorded inventory, and its package picker opens the matching source list. Structured production facts establish episode membership. Sources without a verified display number appear as **Unassigned**. Previewing a video preserves existing composer references. Checkboxes add videos to the composer, and the picker shows the selection count. **Add video** opens the conversation's existing attachment picker from the empty state or picker. Missing media, incomplete inventory and failed detection retain explicit status and Retry controls. A failed analysis leaves segments unavailable.

**Add to chat** adds the current video or selected timeline segment to the same composer. **Whole video** clears the preview's segment scope without changing playback time or existing composer references. The picker also supports whole-video selection across episodes. Each choice retains the source identity, version and original time range. FFmpeg-detected visual segments are independent of authored production shot numbers and video-package indexes. Timeline zoom adjusts horizontal scale while preserving original media time and segment ranges.

The video header and the strip above the composer show the previewed shot's episode, range and comparison version when known. Include the shot in the draft with **Add to chat**.

Pressing the playhead preserves its position. Dragging maps the pointer through the filmstrip's actual on-screen bounds and retains the initial grab offset, including at different page zoom levels.

**Review selected videos** uses existing references or adds the current video or selected segment. A removable **Read-only review** reference records the review mode. Muse checks the footage against the screenplay and applicable delivery requirements, including character binding, dialogue, setting, action and picture quality. Suggestions link to the selected evidence and prepare an editable request. Include the relevant screenplay and any additional delivery requirements in the composer when they are missing from the conversation. An empty composer without attachments can submit directly; existing unfinished input is retained. The Host enforces the chosen interval and the read-only mode.

The authored shot gallery below the compact player uses observed, version-bound `shotRanges` independently of detected cuts. Cards take their thumbnails from the displayed version's own intervals. Shots without observed timing remain disabled with an explanation. Selecting a located shot seeks to its real interval and includes that shot number in the ordinary conversation reference. In the inventory player, open **Visual segment timeline** below the playback bar for detection results and timeline zoom.

**Shot versions** compares playable recordings with the same recorded script, episode, video package and authored shot. Each recording must have an observed range for that shot; filenames do not establish the relationship. Above the player, switching between the first recorded version, **Original V1**, and newer versions preserves the relative playhead position within that shot and leaves existing composer references unchanged. A selected-shot reference includes its known episode, authored shot, original interval, source name and comparison version number when available.

**Adopt new version** beside the selected shot range saves the displayed recording as the preferred version of this shot for this conversation and browser. It preserves all files and does not modify the production project or start generation. Explicit preview choices and advice links keep their selected source; choosing the authored shot again restores its saved preferred version while those exact source bytes remain available. A failed browser-storage write reports that the preference was not saved.

Selected-video references can accompany a natural-language modification request in the same composer. Reference serialization checks the latest inventory before submitting source evidence; a changed or unavailable source refuses submission and keeps the draft for reselection. **Prepare edit** removes the read-only review reference and adds an editable modification request without sending it. Modification and regeneration requests instruct the Agent to retain the original version and unaffected content. Media selection alone authorizes neither operation.

An Agent advice card shows the issue timestamp, observed problem, screenplay or delivery basis and suggested change. The timestamp opens the exact source version at the end of Chat and seeks to the issue. **Use this suggestion in chat** adds the editable change and the full reviewed source or shot interval to the draft, clears read-only review mode and retains existing text, references and attachments. The resulting draft awaits the user's submission. Historical interval links keep their original controls. Stale links report that the selection must be refreshed.

When the delivered source has a newer verified edition of an authored shot, use **Compare with original** in its director card to select that shot and show the version controls. The comparison aligns a manual seek within the same shot across editions when available and otherwise starts at the new edition's midpoint. The card offers shots that match exact selections earlier in the same turn when available. It offers a separate action for each verified range when no selection matches. Native file preview and opening actions remain available.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The settings controller owns a serialized child Cordis scope for optional contributions. The Session video Host service remains separate and available to other consumers. Disabling the video cards stops their inventory observation and visual analysis; video and review-mode reference codecs stay registered so existing drafts can still be sent through ordinary chat. Video references read the current inventory on submission. Review-mode references serialize the recorded read-only intent on submission, keeping protocol text out of the editable request.

The plugin mounts the generated `sessionVideo` Remote contribution and renders generation progress, playable results and explicit deliveries in Chat. The Chat footer hosts the inventory player. The resource provider retains the owning Session, refreshes the inventory from recorded changes, and cancels released reads. Director cards retain independent preview state. Composer references use the existing input-trigger codec and ordinary message submission. Unmounting players releases media, and optional thumbnail failure leaves playback available.

Selection evidence uses the owned `<muse-video-selection>` text envelope. While the workspace is enabled, its user-text rule accepts only the plugin's strict field set and self-consistent source links, then renders compact video labels in sent messages and queue previews. Arbitrary JSON, malformed envelopes and unsupported fields remain plain text. Only interactive labels in the owning conversation can navigate; rendering does not rewrite the logged or model-visible message.

| Source | Responsibility |
|---|---|
| [config.ts](src/config.ts) | Host-validated public startup scale |
| [client/index.ts](src/client/index.ts) | Remote and native Slot registrations |
| [generated-video-node.ts](src/client/generated-video-node.ts) | Places generation progress and results in Chat |
| [ConversationVideoCard.tsx](src/client/ConversationVideoCard.tsx) | Chat footer card and focus return |
| [VideoWorkspace.tsx](src/client/VideoWorkspace.tsx) | Episode filtering, multi-selection, preview and review requests |
| [VideoEditionControls.tsx](src/client/VideoEditionControls.tsx) | Same-shot version preview and browser-local adoption |
| [VideoPlayer.tsx](src/client/VideoPlayer.tsx) | Actual playback, frame capture and media cleanup |
| [VideoTimeline.tsx](src/client/VideoTimeline.tsx) | Controlled time mapping, selection needle and conditional edge fades |
| [target-selection.ts](src/client/target-selection.ts) | Version-bound selections, source evidence and advice-link coordinates |
| [references.ts](src/client/references.ts) | Composer references and submission-time source validation |
| [user-text-rules.ts](src/client/user-text-rules.ts) | Strict owned-envelope matching and compact user-text nodes |
| [VideoSelectionText.tsx](src/client/VideoSelectionText.tsx) | Native inline video labels and same-conversation navigation |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Session video service](../../drama/session-video/README.md) — recorded-source access and bounded visual detection.
- [Chat](../ui-chat/README.md#message-bubbles) — native transcript and pinned contributions.
- [Deliverables](../ui-deliverables/README.md#explicit-deliveries) — declared files and native actions.

<a id="model-experience"></a>
## Model Experience

### Video review and modification

#### What the model sees

The submitted user message contains the review or modification request and delimited structured source evidence, including source identity and version, local path or recorded provider URL, event coordinates, optional production metadata and authored shot number, original segment range, review tool and `review_link`. References remain editable in the normal composer, and the model receives the complete recorded evidence. Inventory, playback, episode filtering and visual-cut detection add no model input.

#### Token effect

Only a submitted review or modification message adds request tokens. Read-only Agent review can consume model tokens. Browsing, selecting media and preparing an unsent draft make no model or generation request.

#### KV Cache effect

Playback and detection preserve the existing request prefix. A later user submission extends ordinary conversation history; the selected provider owns its cache behavior.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits distinguish inspection from media production.

- **Visual cut ranges** — detection does not infer story scenes, dialogue, character continuity or authored shot numbers. It references original-video ranges and creates no separate clip files; the requested Agent review owns content observations and their uncertainty.
- **Recorded supported sources** — omitted or unavailable sources follow the service's inventory diagnostics. A pasted arbitrary URL does not establish an authorized source.
- **Explicit generation** — selecting media and requesting advice do not authorize generation or spending. Modification and regeneration proceed only through the submitted user request and existing Agent tools.
- **Browser media support** — preview requires a compatible decoder. Frame capture may fail for a remote source without usable cross-origin media access.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
