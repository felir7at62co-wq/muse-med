---
kind: upgrade-guide
description: Studio removes the LibTV API and CLI integrations.
---

# Studio LibTV retirement

English | [中文](guide.zh.md)

## Change

Studio removes its LibTV task, CLI and subtitle-postproduction routes and menus. Those HTTP paths return 404. The Studio removes the channel from budget currency and price options and refuses new budgets, quotes and reservations for it. The historical usage view, saved amounts and imported assets remain available. A matching API task that failed before sending and had no references to upload gets a separate release receipt for its outstanding hold. Uncertain holds stay in the ledger.

## Migration

1. Remove calls to the Studio paths under `/studio/api/v1/muse/libtv`, `libtv-cli`, `libtv-postproduction` and `company-cli`. Deploy the gateway and Studio frontend from the same version and remove `MUSE_COMPANY_CLI_CONFIG` from the gateway deployment settings.
2. Open the project and its media library to confirm that previously imported assets still open. Confirm that the budget and price settings offer only active channels. Use the [Studio usage view](../../../../integrations/localminidrama/cloud/README.md) to read historical charges.
3. In the project's budget ledger, use the original entry to reconcile a known terminal operation with an explicitly confirmed final invoice. Keep entries with unknown outcomes for review and use the saved operation ID to check the order and invoice.
