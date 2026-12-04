---
kind: upgrade-guide
description: "Retrying a subset of an unsent video batch writes an ownership record that older Muse hosts cannot read."
---

# Reopening a Muse profile after a split video retry

English | [中文](guide.zh.md)

## Change

A corrected submission can claim individual previews from a batch that provably stopped before sending. The first split records each transferred key in `ownership.v2.json`. An older Host rejects this index and can block generation monitoring and submission across projects sharing that watch directory. Existing profiles keep their index format until a split occurs.

## Migration

1. Upgrade each Host that uses the same `generationWatchRoot`. Its default location is `jubian/generation-watches` under the Muse home directory. Existing watches are read in place.
2. If an older Host has already rejected the index, close it and reopen the same profile with the updated Host. Preserve both ownership files, the original previews and the payment ledger.
3. In the original session, check the status of the requested packs by their original keys. Each accepted pack should retain its own task receipt when the session resumes.

If an ownership index containing split history is later overwritten with zeroes, automatic reconstruction cannot establish which watch received each pack. Preserve the watch directory and payment ledger for recovery before resuming submissions.
