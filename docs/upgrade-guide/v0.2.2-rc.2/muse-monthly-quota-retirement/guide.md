---
kind: upgrade-guide
description: The six monthly console quota write routes now return HTTP 410 without changing saved amounts.
---

# Monthly console quota writes are closed

English | [中文](guide.zh.md)

## Change

Under the configured console base (`/console` by default), POST requests to `/quota/groups`, `/quota/people`, `/quota/person`, `/quota/department`, `/quota/members` and `/leads` return HTTP 410 and write nothing. Existing monthly amounts remain readable and continue to feed the existing stop-list calculation; closing these routes does not clear or migrate them. The console's active funding controls use the gateway money ledger.

## Migration

1. Replace bookmarks and forms for the retired routes with `/console/quota`. Open a person's detail to review a grant or reclaim money; use the funding-pool view for department and group transfers. Members are redirected to their own usage page. Existing permissions and confirmation requirements still apply.
2. Update integrations to use the existing gateway ledger transfer workflow described in the [console reference](../../../../services/muse-console/README.md). Do not copy saved monthly limits into wallet balances as if they were new grants.
3. In a local fixture, confirm that all six old POST routes return 410 without changing saved limits. Verify a permitted ledger grant or reclaim through its confirmation and receipt, and verify that stopped accounts' historical spend remains included when their rows are hidden.
