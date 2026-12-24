---
kind: upgrade-guide
description: "Muse Desktop archives the Skill market and its cloud publishing service while keeping installed Skills and Session bindings."
---

# Muse Desktop Skill market archived

English | [中文](guide.zh.md)

## Change

Muse Desktop previously opened the Skill market from Settings. Desktop no longer registers the `muse-market` and `muse-market-creator` panels, their navigation, upload and review actions, or the `muse-market-cloud` service. Older patches that register the same plugins under different IDs cannot reopen the market.

Desktop retains local Skill packages, activation defaults and each Session’s recorded releases. Archiving these entries leaves cloud publications and personal Skill directories untouched. The native Skill catalog still provides company methods.

## Migration

1. Keep the existing `muse-market` directory and Session logs in the Harness home. No reinstallation is required.
2. If a Desktop integration opens `muse-market` or `muse-market-creator` or calls `museMarketCloud`, stop using those targets. Keep the local `muse-market` and `muse-market-activation` plugin rows.
3. Check that Settings has no Skill market link. Reopen a Session with an active Skill and confirm it loads the recorded version from its installed package.
