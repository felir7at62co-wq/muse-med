---
kind: upgrade-guide
description: "Console data station reads no longer serve earlier answers when the station refuses or is unavailable."
---

# Console data station reads require the station

English | [中文](guide.zh.md)

## Change

The console previously reused data station answers for accepted viewers for up to ten minutes. Each read now reaches the station with the current viewer, so a refusal or outage cannot return an earlier answer. 数据榜 shows its unavailable message when the station cannot answer. The station receives more reads.

## Migration

1. Check the console's `MUSE_CONSOLE_DATA_SOCKET` or `MUSE_CONSOLE_DATA_ORIGIN` and the station's availability before upgrading.
2. After upgrading, open 数据榜 with an authorized account and confirm it loads; if the station is unavailable, restore the station and retry. Size station capacity for the additional reads.
