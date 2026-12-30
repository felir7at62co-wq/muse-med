---
kind: upgrade-guide
description: "Jubian HTTP 403 now reports access denial rather than expired authentication."
---

# Distinguish Jubian access and login failures

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-jubian` now classifies HTTP 403 as `PERMISSION_DENIED`, matching application-envelope 403. HTTP or envelope 401 remains `AUTHENTICATION_REQUIRED`. Local credential failures retain that code but distinguish missing configuration, invalid format and credential-provider failure through package-authored details. No credential is cleared and no failed request is retried.

Desktop replaces direct tools and their token editor with an account-specific official MCP tool and key editor. Legacy direct deployments can still use `jubian_catalog` with `method: auth` for their own project-list check. That check is independent of the official MCP tool list.

## Migration

1. Update consumers that previously treated HTTP 403 as expired authentication to handle `PERMISSION_DENIED` as access denial. Do not repeatedly request sign-in solely from that response.
2. On Desktop, sign in to Muse, open **Settings → Jubian**, paste your official MCP key and choose **Save key**. The previous token stays separate. To use a different key, paste it and choose **Replace key**.
3. Choose **Verify connection** and check for a tool count. This confirms directory access only. See the [tool package](../../../../packages/jubian/tool-jubian/README.md) for the scope of this check.
4. Check existing jobs through `jubian_official`. Pending jobs keep their original records and never migrate or resubmit automatically. Use `prepare` to review supported project or generation changes and `submit` for one Host-confirmed operation. Retain local receipts in `DSH_HOME`. If a result is uncertain, check the original job before doing anything else.
