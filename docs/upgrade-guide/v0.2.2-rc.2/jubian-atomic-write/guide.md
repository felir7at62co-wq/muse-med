---
kind: upgrade-guide
description: "Hosts loading the Jubian tools now supply the atomic file operations package as a peer dependency."
---

# Jubian checkpoint recovery uses the Host file helper

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-tool-jubian` previously declared `@deepseek-ai/dsh-atomic-write` as a direct dependency. The Host now supplies it as a peer. Repair uses the shared `renameAtomicTemp` export under the existing writer lock to set aside unusable checkpoints. Windows retries and stored checkpoint formats are unchanged.

## Migration

1. Custom Host maintainers must include a compatible `@deepseek-ai/dsh-atomic-write` with `renameAtomicTemp` in the runtime that supplies `@deepseek-ai/dsh-tool-jubian`. The shipped CLI and Desktop Host already declare it.
2. Check that the plugin loads without a missing module or export error. In a disposable test directory, verify that recovery preserves an unreadable checkpoint and restores the readable runs. Keep production indexes and checkpoints in place.
