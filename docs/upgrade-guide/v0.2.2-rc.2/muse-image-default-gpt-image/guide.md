---
kind: upgrade-guide
description: "The muse-account key `generationImageModel` is replaced by `generationImageFamily`, and a Muse image without a named model now uses one `gpt-image` model instead of the gateway's `muse-image` channel chain."
---

# Muse images without a named model use one gpt-image model

English | [中文](guide.zh.md)

## Change

An `image_generate` item without `model` used to send `generationImageModel` (default `muse-image`). `muse-image` is the gateway's logical model: it moves through a channel chain that ends outside `gpt-image`, so a call could change models without asking the person. When a named image model's channel was unavailable, the job error's `hint` named `muse-image`, and tool results passed it on.

`generationImageFamily` (default `gpt-image`) replaces `generationImageModel`. An item without `model` now reads the gateway's models and uses the first model of the family that is available, did not fail in its latest call, and takes the item's ratio and count, in the gateway's image channel order. A model belongs to the family when its ID equals the value or starts with the value followed by `-`. The item's quote, the money card and the submission name that model with its price. When no model of the family can take an item, the call quotes and submits nothing, and its `upstream-unavailable` result lists the usable image models with prices in `alternatives` for the agent to put to the person on `ask_user_question`.

Tool results no longer carry a job error's `hint`, and `generation_job` `models` no longer shows the logical image model. An item that names `model` uses that model exactly, as before. The `generationImageModel` key of the `muse-account` plugin is removed.

## Migration

1. Remove `generationImageModel` from the `muse-account` entry in `cordis.yml`, overlays and `cordis.patch.yml`. A configuration that still sets it loads and ignores it.
2. To keep one fixed model, set `generationImageFamily` to that model's ID, for example `gpt-image-2-high`; an exact ID is a family of one. `muse-image` is outside the default family: use it only by naming it in `model` after the person chose it.
3. Replace readers of a job error's `hint` with the job's notes, or with `alternatives` on an `upstream-unavailable` result.
4. Confirm the migration: call `generation_job` with action `models`; its first note names the model an image without `model` uses now. Then call `image_generate` with `quote: true` and no `model`; each quoted item names that model.
