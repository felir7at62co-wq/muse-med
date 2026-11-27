---
kind: upgrade-guide
description: "The account gateway publishes only a configured list of Muse models, all from its `jubian` route; every other route and model id leaves the catalog Desktop lists."
---

# Muse publishes a configured list of models

English | [中文](guide.zh.md)

## Change

`GET /api/desktop-models/providers` and `GET /v1/muse-config` listed every whitelisted route: official DeepSeek, native DeepSeek, Volcengine, Yunying, Bailian and the Jubian route with its own model list. The `selected` catalog policy (default of `MUSE_PUBLIC_MODEL_CATALOG`) now lists exactly the entries in `MUSE_PUBLIC_MODEL_IDS` (comma-separated, display order, the first is the default; each `<route>/<model id>` or a bare id under `jubian`), each named by its id. Without the setting the list is `PUBLIC_MODEL_IDS` in `services/muse-accounts/public-model-catalog.mjs`: `deepseek-v4.1-flash`, `deepseek-v4.1-flash-abliterated` and `gpt-6-astra`. A malformed value stops the gateway at start. The native DeepSeek section is no longer published. `all` is unchanged.

Routes that are no longer listed still answer requests, so a saved selection on one keeps working on the gateway until the directory drops it. Desktop registers only listed routes. It moves a saved default model on an unlisted route to the first listed model. A session or Bot pinned to an unlisted model must be switched to a listed model by hand.

Desktop's route-to-route retry after a supplier error needs a second listed route. With one route, only the route's own retries remain.

`--append-jubian-tested` now adds only `claude-opus-5-5` and `claude-fable-5-2`.

## Migration

1. Add the published ids to the `jubian` provider of the private model directory, with context window, output limit, image input and reasoning levels measured on the server. Keep the other routes in the directory.
2. Run `missingPublicModels(metadata)` from `public-model-catalog.mjs` on the staged directory and expect `[]`. A directory without any of them publishes an empty list.
3. Deploy the gateway, then fetch `/api/desktop-models/providers` signed in: one provider `jubian`, named `Muse`, the published ids in their configured order.
4. Send one request with a tool call to each published id through `/api/desktop-models/jubian/chat/completions`.
5. Tell users with pinned sessions or Bots to pick a listed model.
