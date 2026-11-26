---
description: "Append-only cost ledger for Muse supplier calls and the monitor that reports refused and silent supplier lines."
kind: "package-reference"
---

# Muse ledger

English | [中文](README.zh.md)

## Summary

The Muse ledger records one row per supplier call so that spend can be traced to a person, a project and a supplier reference. It is a separate service with its own SQLite file and is not connected to any live writer yet: no gateway, Jingliu or Script workshop code sends it rows, and nothing in this directory reads a credential. The design is in the cost ledger design document kept with the billing notes.

## Rows

- A row is one fact. A `call` row says a call was made; a `result` row, linked by `ref_source_key`, says how it ended. A later row never changes an earlier one: triggers refuse `UPDATE` and `DELETE`, and each row stores the hash of the row before it, which `verify()` recomputes.
- A hash chain cannot show that the last rows were deleted. `tip()` returns the last row's position and hash; keep it outside the ledger on a schedule and pass it to `verify({tip})`.
- Writers are unique by `(writer, source_key)`. The same row again is a duplicate; the same key with different content is a conflict that is kept in `conflicts`, never merged. The same supplier reference under two different calls is also a conflict.
- Unknown is empty, never zero. Unpriced, unknown-usage and unknown-outcome calls store `cost_micros = null`; only a call that was not sent, was rejected by the supplier, or has an explicit free price may store 0.
- Money is whole millionths of a yuan. Credit has its own columns and states.
- The "who" columns are the ones the identity design supplies at call time and are stored as given. The ledger holds no conversation text, prompt, file name or credential; any other field is refused, and an error names the field, not its value.

## Monitor

`monitor.mjs` reads stored rows and reports, as data, a supplier line that refuses calls (HTTP 402 or an out-of-balance code in two minutes with no success, three refusals in a row, 401 or 403, a flood of 429) and a line that normally has traffic (calls in at least 12 different minutes of the last hour, so a line that runs in a burst is not counted) and has none for five minutes. A notice is returned once, again when its reason becomes worse, and when the line recovers after five quiet minutes of successes. `notice.mjs` turns a notice into fixed Chinese text with no model, and `notify.mjs` delivers it to each configured sink and retries until one sink takes it. `spend.mjs` adds one more watch: the supplier cost of calls that raised no approval card (each below the card threshold, ¥1,000 by default), summed per Beijing day over every channel. A notice is due when the day passes the limit (¥4,000 by default, counting every kind of call: chat, transcription, search, images and video) and again at each further multiple. Both numbers are configurable, cost that is not known is counted apart and never added as 0, and the watch only reminds: it does not block or stop anything. The monitor never pays, never changes a supplier and never stores a key.

## Tests

Run `node --test` in this directory with Node 22.13 or later.
