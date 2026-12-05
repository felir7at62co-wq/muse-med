---
kind: upgrade-guide
description: Muse account-data-v1 details no longer carry usage, and custom account implementations must provide a separate usage read.
---

# Muse relay usage is a separate account read

English | [中文](guide.zh.md)

## Change

For gateways with account-data-v1, `museAccount.details` returns identity, profile, departments and recorded history; `MuseAccountRelayDetails` no longer has `usage`. The new `museAccount.usage(request)` Remote returns one `MuseAccountRelayUsage` page from `/api/muse/usage`, with the same saved login, revision check and cursor rules. Full personal details keep `usage` unchanged. Custom implementations passed to `MuseAccountController` or `MuseAccountService` fail TypeScript checking until they add the new method: a gateway receives `usage(cookie, request)`, and a service controller receives `usage(request)`. The bundled gateway and controller supply both.

## Migration

1. Where code reads `details.usage` after narrowing `protocol === 'account-data-v1'`, call `museAccount.usage({ period, offset, limit, cursor, range })` instead and read its `summary`, `items` and `nextCursor`. Pass `nextCursor` as the next request's `cursor` and keep the displayed `from` and `to` as `range`.
2. Add `usage` to custom gateways, service controllers and test doubles using the [account types](../../../../packages/host/muse-account/src/types.ts). A gateway reads `/api/muse/usage` with the supplied cookie and no caller-selected account.
3. Run the integration's TypeScript check, sign in, and open **Settings → MUSE**. Confirm that the profile appears before the usage card and that a stalled usage read shows **Usage did not load · Retry** in the usage card only.
