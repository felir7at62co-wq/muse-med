---
kind: upgrade-guide
description: Plugins that call Model.guard must capture request settings directly.
---

# Remove Session model guards

English | [中文](guide.zh.md)

## Change

The public Agent model interface removes `Model.guard` and the `ModelSelectionGuard` type. A Session can change its model and reasoning effort while a request or background task runs. Prepared steps keep their captured selection.

## Migration

1. Replace calls to `agent.model.guard()` with the selection of the request that owns the operation. Tool bodies can read the provider, model, and effort from the committed header using `agent.session.requestHeader()`.
2. Pass the captured values to the operation. Use the owning Session, workspace, and directory services to verify ownership and the operation's signal to handle cancellation.
3. In an offline test, switch the model or reasoning effort while the operation is pending. Check that the original work keeps its configuration and that preparation of the next conversation step sees the new selection.
