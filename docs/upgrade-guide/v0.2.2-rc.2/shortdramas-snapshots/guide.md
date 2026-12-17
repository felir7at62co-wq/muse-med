---
kind: upgrade-guide
description: "Short Drama Creator Center ranking reads now return saved snapshots instead of fetching the source."
---

# Short Drama Creator Center saved rankings

English | [中文](guide.zh.md)

## Change

Member requests to `GET /api/shortdramas/ranking` no longer fetch a ranking from the source account. They return the last saved result or 404 with `reason: 'not-synced'`. The new `GET /api/shortdramas/snapshot` returns the same fields and a required `stale` flag. Old process-memory caches are not transferred.

## Migration

1. Point member and Muse clients to `/api/shortdramas/snapshot` and validate the required fields, including `stale`. If the endpoint is absent or the fields are missing, report unavailable and never fall back to the old `ranking` route, which may contact the source on an older station.
2. Have an administrator explicitly sync each required board with `POST /api/admin/shortdramas/sync` and `{board}`. Confirm the member snapshot returns `fromCache: true`, `cachedAt` equal to `observedAt`, and the expected board. A supervised probe does not save a ranking.
