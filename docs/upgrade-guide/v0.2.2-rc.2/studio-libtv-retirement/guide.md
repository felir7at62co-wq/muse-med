---
kind: upgrade-guide
description: Studio removes the LibTV API and CLI integrations.
---

# Studio LibTV retirement

English | [中文](guide.zh.md)

## Change

Studio removes its LibTV task, CLI and subtitle-postproduction routes and menus. Those HTTP paths return 404. The Studio also removes the channel from budget currency and price options and refuses new budgets, quotes, reservations and reconciliation for it. The historical usage view, saved amounts and imported assets remain available.

## Migration

1. Remove calls to the Studio paths under `/studio/api/v1/muse/libtv`, `libtv-cli`, `libtv-postproduction` and `company-cli`. Deploy the gateway and Studio frontend from the same version and remove `MUSE_COMPANY_CLI_CONFIG` from the gateway deployment settings.
2. Open the project and its media library to confirm that previously imported assets still open. Confirm that the budget and price settings offer only active channels. Use the [Studio usage view](../../../../integrations/localminidrama/cloud/README.md) to read historical charges.
