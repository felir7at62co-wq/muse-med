---
kind: upgrade-guide
description: The console's usage answer states whom its figures cover, so a lead's group usage is never read as the whole company's.
---

# Company usage coverage

English | [中文](guide.zh.md)

## Change

`/console/api/usage` now always answers a `scope` object: `role` is `owner`, `admin` or `lead`, and `everyone` is true only for the owner and the full administrators. The figures were already limited to the viewer's members for a lead; the answer now says so.

`company_status` with `view: "usage"` passes `scope` through and adds `coverageNote` when `everyone` is false, telling the Bot to say whose usage it reports. Its refusal for an administrator-only view now names what a lead can still read.

## Migration

1. Redeploy `muse-console` with the desktop that reads it. A desktop built with this change rejects an older console's usage answer as `invalid-response`, because `scope` is required.
2. Update anything else that reads the console JSON to use `scope.everyone` instead of assuming an administrator's answer: a lead's totals, series, people and ranking cover them and their members only.
3. When `company_status` reports usage for a lead, keep the `coverageNote` wording so the person knows the figures are their group's.
4. Confirm the deployment: request `/console/api/usage` with a lead's account token and see `scope.everyone` false, then with an administrator's token and see it true; ask `company_status` for usage in a Main Bot signed in as a lead and see `coverageNote` in the answer.
