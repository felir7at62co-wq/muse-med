---
kind: upgrade-guide
description: Chat replaces video generation progress with the director in place, and custom compositions need tool, resource and conversation services.
---

# Session video cards and composition

English | [中文](guide.zh.md)

## Change

The Session video plugin requires `tools` and registers `muse_video` for inventory, version-bound production metadata and selected-interval review. Authored shot intervals are optional; older videos remain playable without a binding.

Generated and delivered videos display the video director directly in their Chat cards. Chat shows progress for a submitted video generation request. The director replaces the progress card at the same position when the task records a playable result. The header's **Conversation videos** control and recorded selection links open the inventory player at the end of Chat. The `ui-session-video` entry uses Chat, resources, Session and composer services. You can remove `sidebarRight` and `sidebarRightTabs` dependencies added solely for this entry when no other plugin needs them. Advice links can carry a bounded `suggestion` to prepare an unsent edit request against the same source, version and selected interval. Chat also requires `conversation` to report application-resource navigation failures through the owning input. Shipped Muse profiles already provide the required services.

Previously message-only `muse_video` failures now include `error.info.name` and `error.info.code` on error tool results. Missing Agent context uses `ToolContextUnavailableError` (`TOOL_CONTEXT_UNAVAILABLE`); additional argument checks use `ToolArgsError` (`INVALID_ARGS`); video-domain failures use `SessionVideoError`. Consumers that classify failures by message text must use these identities. Existing error codes keep their names.

## Migration

1. For `session-video`, mount the tool registry and its system-prompt dependency in the same Agent scope. See the [media service reference](../../../../packages/drama/session-video/README.md) for binding and review limits.
2. For `ui-session-video`, keep the canonical entry id and provide the services declared by its [Client entry](../../../../packages/client/ui-session-video/src/client/index.ts). Follow the [video card composition](../../../../packages/client/ui-session-video/README.md#use-this-package) for its media and Client rows.
3. For `ui-chat`, mount the `ui-conversation` plugin that provides `conversation`, alongside the existing conversation assembly service. See the [Chat reference](../../../../packages/client/ui-chat/README.md).
4. For `muse_video` failure consumers, branch on `error.info.name` and `error.info.code` instead of parsing message text. Follow the [tool failure recovery guidance](../../../../packages/drama/session-video/README.md#tool-failures).
5. Confirm the Client entries activate without missing-service warnings. Verify that a video generation request shows progress in Chat and that its playable result shows the director at the same position. Press Play once. Open **Select a segment** to reveal the segment timeline and zoom. Use **Conversation videos** to browse the inventory at the end of Chat. Submit a selected-range review through the existing input. Bring a suggestion into the draft and verify that the unsent draft keeps existing text and exact video references. Confirm failed tool calls retain their structured identity.

Existing Session generations remain unchanged; private source checkpoints rebuild automatically.
