---
kind: upgrade-guide
description: Console video confirmations require explicit supported seconds, usable named asset versions and a known price.
---

# Console video confirmations retain the chosen version and a known price

English | [中文](guide.zh.md)

## Change

The video workbench no longer replaces an explicitly named unavailable asset version with the card's current picture. A usable named version must be completed and have its own output reference. Unbound assets retain the current selection and existing missing-picture warning.

The confirmation shows the effective reference versions, price and any valid gateway cap separately. Unknown prices, wrong-model quotes and invalid caps cannot create a confirmation token. Explicit zero remains free. Legacy known prices without a cap remain supported; cap-only unknown prices are not a supported submission path.

Before the first submit, the server rereads the price and cap and checks exact asset identities, chosen versions, references and video settings. A change invalidates the old confirmation. Restoring old values cannot reuse it. Already accepted or unanswered requests keep their original key and payload rather than generating automatically.

Generation seconds preserve an explicit confirmation-page choice, then the shot’s generation parameters or the project default. The workbench no longer rounds or truncates source-shot timing into a generation choice. Without a choice or default, select seconds in the existing confirmation. Only the selected model’s supported integers can be quoted or submitted; invalid choices show its actual range or tiers. Fractional source and output timings remain unchanged.

## Migration

1. Select generation seconds from the model’s supported values before reading its price when there is no saved default. A fractional source duration does not select generation seconds. Existing legal defaults remain usable; an invalid explicit choice never falls back to them.
2. For a blocked named version, check the intended shot reference. If another existing version is chosen, obtain a new quote and review it; do not expect an automatic fallback or recreate a paid image to unlock confirmation.
3. When the price is unavailable, use 重新报价 after the source recovers. A blank amount is not free. Requoting alone never submits a video.
4. Check the reference versions, price and supplied cap before confirming. Repeated submission of that confirmation retains the same request key; changing the price or asset requires a new confirmation.
5. Keep accepted or uncertain request records and check 生成任务 before starting a new job. No persisted task, asset card, account or permission migration is required. See the [console reference](../../../../services/muse-console/README.md).
