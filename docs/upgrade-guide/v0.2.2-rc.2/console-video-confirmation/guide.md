---
kind: upgrade-guide
description: Console video confirmations no longer substitute an unavailable named version or authorize an unknown price.
---

# Console video confirmations retain the chosen version and a known price

English | [中文](guide.zh.md)

## Change

The video workbench no longer replaces an explicitly named unavailable asset version with the card's current picture. A usable named version must be completed and have its own output reference. Unbound assets retain the current selection and existing missing-picture warning.

The confirmation shows the effective reference versions, price and any valid gateway cap separately. Unknown prices, wrong-model quotes and invalid caps cannot create a confirmation token. Explicit zero remains free. Legacy known prices without a cap remain supported; cap-only unknown prices are not a supported submission path.

Before the first submit, the server rereads the price and cap and checks exact asset identities, chosen versions, references and video settings. A change invalidates the old confirmation. Restoring old values cannot reuse it. Already accepted or unanswered requests keep their original key and payload rather than generating automatically.

## Migration

1. For a blocked named version, check the intended shot reference. If another existing version is chosen, obtain a new quote and review it; do not expect an automatic fallback or recreate a paid image to unlock confirmation.
2. When the price is unavailable, use 重新报价 after the source recovers. A blank amount is not free. Requoting alone never submits a video.
3. Check the reference versions, price and supplied cap before confirming. Repeated submission of that confirmation retains the same request key; changing the price or asset requires a new confirmation.
4. Keep accepted or uncertain request records and check 生成任务 before starting a new job. No persisted task, asset card, account or permission migration is required. See the [console reference](../../../../services/muse-console/README.md).
